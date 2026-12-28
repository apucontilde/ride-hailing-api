// Command payrecon reconciles a provider settlement batch JSON file (or stdin)
// against paid payment attempts/capture ledger entries
// (api_plans/[payments]_payment_domain_model.md).
//
// Input shape:
//
//	{"provider":"stripe","batch_id":"batch_2026_01","lines":[
//	  {"line_id":"l1","provider_charge_id":"ch_123","amount_cents":1250,"currency":"USD"}
//	]}
//
// The command is idempotent per (provider,batch_id,line_id) and exits non-zero
// when any line is unmatched or mismatched so cron/ops alerts can fire.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"time"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/database"
	"ride-hailing-api/internal/repository"
)

type batchInput struct {
	Provider string                          `json:"provider"`
	BatchID  string                          `json:"batch_id"`
	Lines    []repository.ReconciliationLine `json:"lines"`
}

func main() {
	os.Exit(run())
}

func run() int {
	var inputPath string
	var allowMismatch bool
	flag.StringVar(&inputPath, "input", "", "settlement batch JSON file (default stdin)")
	flag.BoolVar(&allowMismatch, "allow-mismatch", false, "exit 0 even when unmatched/mismatched lines exist")
	flag.Parse()

	var reader io.Reader = os.Stdin
	if inputPath != "" {
		f, err := os.Open(inputPath)
		if err != nil {
			return failf("open input: %v", err)
		}
		defer func() { _ = f.Close() }()
		reader = f
	}
	var input batchInput
	dec := json.NewDecoder(reader)
	if err := dec.Decode(&input); err != nil {
		return failf("decode batch JSON: %v", err)
	}
	if input.Provider == "" || input.BatchID == "" {
		return failf("provider and batch_id are required")
	}

	cfg := config.Load()
	db, err := database.Connect(cfg)
	if err != nil {
		return failf("connect database: %v", err)
	}
	defer func() { _ = db.Close() }()

	repo := repository.NewPaymentDomainRepo(db)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	result, err := repo.ReconcileBatch(ctx, repository.ReconcileBatchRequest{
		Provider: input.Provider,
		BatchID:  input.BatchID,
		Lines:    input.Lines,
	})
	if err != nil {
		return failf("reconcile batch: %v", err)
	}
	out, _ := json.MarshalIndent(result, "", "  ")
	fmt.Println(string(out))
	if !allowMismatch && (result.Unmatched > 0 || result.Mismatched > 0) {
		return 2
	}
	return 0
}

func failf(format string, args ...any) int {
	fmt.Fprintf(os.Stderr, "payrecon: "+format+"\n", args...)
	return 1
}
