package repository

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"sync"
	"testing"

	"github.com/jmoiron/sqlx"
)

// scriptedDB is a tiny database/sql driver for DB-free repository tests. It
// records every query and lets the test answer each statement with canned rows
// or an injected error, so cache hit/expiry/single-flight/failure paths can be
// exercised through the real repository methods without Postgres.
type scriptedDB struct {
	mu      sync.Mutex
	queries []string
	handler func(query string, args []driver.NamedValue) (columns []string, rows [][]driver.Value, err error)
}

func newScriptedDB(handler func(query string, args []driver.NamedValue) (columns []string, rows [][]driver.Value, err error)) *scriptedDB {
	return &scriptedDB{handler: handler}
}

func (s *scriptedDB) open(t *testing.T) *sqlx.DB {
	t.Helper()
	sqlDB := sql.OpenDB(&scriptedConnector{s: s})
	t.Cleanup(func() { _ = sqlDB.Close() })
	return sqlx.NewDb(sqlDB, "postgres")
}

func (s *scriptedDB) queryCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.queries)
}

type scriptedConnector struct{ s *scriptedDB }

func (c *scriptedConnector) Connect(context.Context) (driver.Conn, error) {
	return &scriptedConn{s: c.s}, nil
}
func (c *scriptedConnector) Driver() driver.Driver { return scriptedDriver{} }

type scriptedDriver struct{}

func (scriptedDriver) Open(string) (driver.Conn, error) {
	return nil, errors.New("scripted driver does not support DSN open")
}

type scriptedConn struct{ s *scriptedDB }

func (c *scriptedConn) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("scripted driver: prepare not supported")
}
func (c *scriptedConn) Close() error { return nil }
func (c *scriptedConn) Begin() (driver.Tx, error) {
	return nil, errors.New("scripted driver: transactions not supported")
}

func (c *scriptedConn) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	c.s.mu.Lock()
	c.s.queries = append(c.s.queries, query)
	handler := c.s.handler
	c.s.mu.Unlock()
	columns, rows, err := handler(query, args)
	if err != nil {
		return nil, err
	}
	return &scriptedRows{columns: columns, rows: rows}, nil
}

func (c *scriptedConn) ExecContext(_ context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	_, err := c.QueryContext(context.Background(), query, args)
	return nil, err
}

type scriptedRows struct {
	columns []string
	rows    [][]driver.Value
	next    int
}

func (r *scriptedRows) Columns() []string { return r.columns }
func (r *scriptedRows) Close() error      { return nil }
func (r *scriptedRows) Next(dest []driver.Value) error {
	if r.next >= len(r.rows) {
		return io.EOF
	}
	row := r.rows[r.next]
	r.next++
	for i := range dest {
		if i < len(row) {
			dest[i] = row[i]
		} else {
			dest[i] = nil
		}
	}
	return nil
}
