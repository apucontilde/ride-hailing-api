// @title						Ride-Hailing API
// @version					0.1.0
// @description				Go + Gin ride-hailing backend: auth, rides, driver dispatch, geolocation, navigation, and places.
// @host						localhost:8080
// @BasePath					/
// @securityDefinitions.apikey	BearerAuth
// @in							header
// @name						Authorization
// @description				JWT access token. Include as `Authorization: Bearer <token>`.
package main

import (
	"context"
	"fmt"
	"log"
	"sync"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/database"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/internal/service"
)

func main() {
	if err := run(); err != nil {
		log.Fatalf("%v", err)
	}
}

// run holds the real startup so that every early return unwinds through
// run's defers — logging a fatal from main() instead would skip db.Close().
func run() error {
	cfg := config.Load()
	if err := cfg.Validate(); err != nil {
		return err
	}

	db, err := database.Connect(cfg)
	if err != nil {
		return fmt.Errorf("failed to connect to database: %w", err)
	}
	defer func() { _ = db.Close() }()

	if err := database.RunMigrations(db); err != nil {
		return fmt.Errorf("failed to run migrations: %w", err)
	}

	if err := database.SeedPlaces(db, cfg); err != nil {
		return fmt.Errorf("failed to seed places: %w", err)
	}

	// Transactional outbox relay (api_plans/
	// [consistency]_conditional_transitions_and_outbox.md): claims due events
	// with SKIP LOCKED/leases, dispatches idempotently and retries with
	// backoff. One shared service is injected into the router so producer and
	// relay use the same instance; shutdown cancels the loop and waits for it.
	outboxService := service.NewOutboxService(repository.NewOutboxRepo(db), service.NewDefaultOutboxDispatcher())
	outboxCtx, stopOutbox := context.WithCancel(context.Background())
	var outboxWG sync.WaitGroup
	outboxWG.Add(1)
	go func() {
		defer outboxWG.Done()
		if err := outboxService.Run(outboxCtx, service.DefaultOutboxPollInterval); err != nil {
			log.Printf("outbox relay stopped with error: %v", err)
		}
	}()
	defer func() {
		stopOutbox()
		outboxWG.Wait()
	}()

	r := router.Setup(cfg, db, router.WithOutboxService(outboxService))

	// Driver liveness sweep (api_plans
	// [dispatch]_reliability_and_no_driver_false_negative).
	//
	// MarkStaleDriversOffline was on the GeoRepository interface with no
	// production caller anywhere in the tree, so a driver who stopped
	// publishing positions stayed stored as "online" forever in the dispatch
	// view. It has a caller now: this sweeper, immediately at boot and then
	// once per DefaultSweeperInterval.
	//
	// Scope, stated narrowly because it is easy to over-claim: the sweep writes
	// driver_positions.status and NOTHING else. That is the column dispatch
	// filters on, so it is what honesty about dispatch-eligibility means. It
	// does not touch drivers.status (the profile record — only the driver's own
	// status write may change that), and it does not change what
	// GET /api/v1/drivers/:id/location answers: that query selects no status
	// column at all (internal/repository/geo_repo.go:127-134), so a driver
	// whose app died reads the same before and after a sweep.
	//
	// It is NOT a keep-alive and does not make anyone dispatchable — that is
	// GeoRepository.TouchDriverPresence, called by the driver status handler
	// whenever the request asks for status "online". That check is STATELESS
	// (internal/handler/driver.go:190: `body.Status == "online"`, the status
	// the client asked for, not the driver's previous one) — there is no
	// offline→online state machine anywhere in this path, and a repeat "online"
	// write simply refreshes again. The two are complementary: the presence
	// write makes a just-online/stationary driver visible to dispatch, and the
	// sweep makes the stored dispatch status honest again once they go quiet.
	//
	// A second GeoRepo over the same `*sqlx.DB` is deliberate: it is a thin
	// struct around the existing connection pool, so it adds no connections and
	// no configuration, and it keeps the sweeper's lifecycle in main rather
	// than inside the router where it would be untestable.
	sweeper := service.NewDriverLivenessSweeper(repository.NewGeoRepo(db), service.DefaultSweeperInterval)
	sweeper.Start()
	defer sweeper.Stop()

	addr := ":" + cfg.ServerPort
	log.Printf("server starting on %s", addr)
	// HTTP/1.1 only: cleartext h2c is deliberately deferred (api_plans/
	// [perf]_response_compression_and_pools.md D3); re-evaluate when a TLS
	// terminator exists, since Go enables HTTP/2 automatically over TLS.
	if err := r.Run(addr); err != nil {
		return fmt.Errorf("server failed: %w", err)
	}
	return nil
}
