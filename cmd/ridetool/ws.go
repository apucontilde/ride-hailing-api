package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

const defaultPingInterval = 10 * time.Second

// WebSocketURL builds the /ws URL with the access token in the query string,
// matching the server's AuthRequiredWS contract. Callers must never log it.
func WebSocketURL(baseURL, token string) (string, error) {
	if token == "" {
		return "", errors.New("token is required for the websocket connection")
	}
	u, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("invalid API base URL %q", baseURL)
	}
	switch u.Scheme {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	case "ws", "wss":
	default:
		return "", fmt.Errorf("invalid API base URL %q: scheme must be http or https", baseURL)
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/ws"
	u.RawPath = ""
	q := url.Values{}
	q.Set("access_token", token)
	u.RawQuery = q.Encode()
	return u.String(), nil
}

// HoldDriverSocket opens the driver WebSocket, sends app-level ping frames on
// pingInterval so the hub's liveness stays fresh, and blocks until ctx is
// cancelled or the server closes the socket.
func HoldDriverSocket(ctx context.Context, baseURL, token string, pingInterval time.Duration, out io.Writer) error {
	return HoldDriverSocketWithRefresh(ctx, baseURL, token, pingInterval, out, nil)
}

// HoldDriverSocketWithRefresh is HoldDriverSocket plus an optional heartbeat
// call on the same interval. `driver online --hold` uses it to keep the
// driver_positions row fresh (dispatch liveness expires after ~30s).
func HoldDriverSocketWithRefresh(
	ctx context.Context,
	baseURL, token string,
	pingInterval time.Duration,
	out io.Writer,
	refresh func(context.Context) error,
) error {
	if pingInterval <= 0 {
		pingInterval = defaultPingInterval
	}
	if out == nil {
		out = io.Discard
	}
	wsURL, err := WebSocketURL(baseURL, token)
	if err != nil {
		return err
	}
	dialer := websocket.Dialer{HandshakeTimeout: 15 * time.Second}
	conn, resp, err := dialer.DialContext(ctx, wsURL, nil)
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close()
	}
	if err != nil {
		return fmt.Errorf("driver websocket connection failed: %s", Redact(err.Error(), token))
	}
	defer func() { _ = conn.Close() }()

	writeFormat(out, "driver socket connected; holding until Ctrl+C (ping every %s)\n", pingInterval)

	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.WriteControl(websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""),
				time.Now().Add(time.Second))
			_ = conn.Close()
		case <-done:
		}
	}()
	defer close(done)

	readErr := make(chan error, 1)
	go func() {
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				readErr <- err
				return
			}
		}
	}()

	ticker := time.NewTicker(pingInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return nil
		case err := <-readErr:
			if ctx.Err() != nil {
				return nil
			}
			return fmt.Errorf("driver websocket closed: %s", Redact(err.Error(), token))
		case <-ticker.C:
			if err := conn.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
				return fmt.Errorf("driver websocket deadline failed: %s", Redact(err.Error(), token))
			}
			if err := conn.WriteJSON(map[string]string{"type": "ping"}); err != nil {
				if ctx.Err() != nil {
					return nil
				}
				return fmt.Errorf("driver websocket ping failed: %s", Redact(err.Error(), token))
			}
			if refresh != nil {
				if err := refresh(ctx); err != nil {
					if ctx.Err() != nil {
						return nil
					}
					return fmt.Errorf("driver location refresh failed: %s", Redact(err.Error(), token))
				}
			}
		}
	}
}
