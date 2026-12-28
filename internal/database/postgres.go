package database

import (
	"fmt"
	"log"

	"github.com/jmoiron/sqlx"
	_ "github.com/lib/pq"

	"ride-hailing-api/internal/config"
)

func Connect(cfg *config.Config) (*sqlx.DB, error) {
	db, err := sqlx.Connect("postgres", cfg.DatabaseURL())
	if err != nil {
		return nil, fmt.Errorf("failed to connect to database: %w", err)
	}

	// Pool sizing and the aggregate datasource budget are documented in
	// internal/database/pool_budget.go (api_plans/[perf]_response_compression_and_pools.md D4).
	db.SetMaxOpenConns(MainPoolMaxOpenConns)
	db.SetMaxIdleConns(MainPoolMaxIdleConns)
	db.SetConnMaxLifetime(MainPoolConnMaxLifetime)

	if err := db.Ping(); err != nil {
		return nil, fmt.Errorf("failed to ping database: %w", err)
	}

	log.Println("connected to PostgreSQL")
	return db, nil
}
