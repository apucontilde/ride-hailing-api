package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const maxResponseBytes = 2 << 20

// APIError is the parsed backend error contract:
// {"error":{"code":"...","message":"..."}}. Message is public and safe to show.
type APIError struct {
	StatusCode int
	Code       string
	Message    string
}

func (e *APIError) Error() string {
	switch {
	case e.Code != "" && e.Message != "":
		return fmt.Sprintf("API error %d %s: %s", e.StatusCode, e.Code, e.Message)
	case e.Message != "":
		return fmt.Sprintf("API error %d: %s", e.StatusCode, e.Message)
	case e.Code != "":
		return fmt.Sprintf("API error %d %s: %s", e.StatusCode, e.Code, http.StatusText(e.StatusCode))
	default:
		return fmt.Sprintf("API error %d: %s", e.StatusCode, http.StatusText(e.StatusCode))
	}
}

type errorEnvelope struct {
	Error *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// Client talks to the real public API only.
type Client struct {
	BaseURL string
	HTTP    *http.Client
	Token   string
}

// NewClient validates the API base URL and builds a client.
func NewClient(baseURL string, httpClient *http.Client) (*Client, error) {
	trimmed := strings.TrimSpace(baseURL)
	if trimmed == "" {
		return nil, errors.New("missing API base URL: pass --api or set RIDETOOL_API")
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return nil, fmt.Errorf("invalid API base URL %q", baseURL)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("invalid API base URL %q: scheme must be http or https", baseURL)
	}
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 30 * time.Second}
	}
	return &Client{BaseURL: strings.TrimRight(trimmed, "/"), HTTP: httpClient}, nil
}

// Redact replaces a secret token with "***" in any diagnostic text.
func Redact(text, secret string) string {
	if secret == "" || text == "" {
		return text
	}
	return strings.ReplaceAll(text, secret, "***")
}

func (c *Client) do(ctx context.Context, method, path string, body, out any) error {
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("%s %s: encode request: %w", method, path, err)
		}
		reader = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, reader)
	if err != nil {
		return fmt.Errorf("%s %s: build request: %w", method, path, err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Accept", "application/json")
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}

	resp, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("%s %s: request failed: %s", method, path, Redact(err.Error(), c.Token))
	}
	defer func() { _ = resp.Body.Close() }()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return fmt.Errorf("%s %s: read response: %s", method, path, Redact(err.Error(), c.Token))
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return c.apiError(resp.StatusCode, raw)
	}
	if out != nil {
		if len(bytes.TrimSpace(raw)) == 0 {
			return fmt.Errorf("%s %s: empty JSON response (status %d)", method, path, resp.StatusCode)
		}
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("%s %s: invalid JSON response (status %d): %v", method, path, resp.StatusCode, err)
		}
	}
	return nil
}

func (c *Client) apiError(status int, raw []byte) error {
	apiErr := &APIError{StatusCode: status}
	var env errorEnvelope
	if json.Unmarshal(raw, &env) == nil && env.Error != nil {
		apiErr.Code = env.Error.Code
		apiErr.Message = env.Error.Message
	}
	if apiErr.Code == "" && apiErr.Message == "" {
		snippet := strings.TrimSpace(string(raw))
		if len(snippet) > 200 {
			snippet = snippet[:200] + "..."
		}
		if snippet != "" {
			apiErr.Message = snippet
		} else {
			apiErr.Message = http.StatusText(status)
		}
	}
	apiErr.Code = Redact(apiErr.Code, c.Token)
	apiErr.Message = Redact(apiErr.Message, c.Token)
	return apiErr
}

type LoginUser struct {
	ID    string `json:"id"`
	Email string `json:"email"`
	Role  string `json:"role"`
}

type LoginResponse struct {
	AccessToken string    `json:"access_token"`
	User        LoginUser `json:"user"`
}

// Login authenticates with email/password and stores the access token on the
// client. Neither the password nor the returned token is ever logged.
func (c *Client) Login(ctx context.Context, email, password string) (*LoginResponse, error) {
	email = strings.TrimSpace(email)
	if email == "" {
		return nil, errors.New("missing email: pass --email or set RIDETOOL_EMAIL")
	}
	if password == "" {
		return nil, errors.New("missing password: pass --password or set RIDETOOL_PASSWORD")
	}
	var resp LoginResponse
	if err := c.do(ctx, http.MethodPost, "/api/v1/auth/login",
		map[string]string{"email": email, "password": password}, &resp); err != nil {
		return nil, fmt.Errorf("login as %s: %w", email, err)
	}
	if strings.TrimSpace(resp.AccessToken) == "" {
		return nil, fmt.Errorf("login as %s: response missing access_token", email)
	}
	c.Token = resp.AccessToken
	return &resp, nil
}

// InferRole resolves the account role from an existing bearer token by probing
// the role-gated profile endpoints.
func (c *Client) InferRole(ctx context.Context) (string, error) {
	if c.Token == "" {
		return "", errors.New("cannot determine role without a token")
	}
	err := c.do(ctx, http.MethodGet, "/api/v1/driver/me", nil, nil)
	if err == nil {
		return "driver", nil
	}
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.StatusCode != http.StatusForbidden {
		return "", fmt.Errorf("determine account role: %w", err)
	}
	if rerr := c.do(ctx, http.MethodGet, "/api/v1/rider/me", nil, nil); rerr == nil {
		return "rider", nil
	} else {
		return "", fmt.Errorf("determine account role: %w", rerr)
	}
}

// Ride mirrors the fields of internal/model/ride.go's public ride JSON.
type Ride struct {
	ID             string  `json:"id"`
	RiderID        string  `json:"rider_id"`
	DriverID       *string `json:"driver_id"`
	Status         string  `json:"status"`
	PickupLat      float64 `json:"pickup_lat"`
	PickupLng      float64 `json:"pickup_lng"`
	DropoffLat     float64 `json:"dropoff_lat"`
	DropoffLng     float64 `json:"dropoff_lng"`
	PickupAddress  string  `json:"pickup_address"`
	DropoffAddress string  `json:"dropoff_address"`
	VehicleType    string  `json:"vehicle_type"`
}

type rideEnvelope struct {
	Ride *Ride `json:"ride"`
}

func currentRidePath(role string) (string, error) {
	switch role {
	case "driver":
		return "/api/v1/driver/rides/current", nil
	case "rider":
		return "/api/v1/rides/current", nil
	default:
		return "", fmt.Errorf("invalid role %q: must be rider or driver", role)
	}
}

func ridePath(role, rideID string) (string, error) {
	if strings.TrimSpace(rideID) == "" {
		return "", errors.New("ride id is required")
	}
	escaped := url.PathEscape(strings.TrimSpace(rideID))
	switch role {
	case "driver":
		return "/api/v1/driver/rides/" + escaped, nil
	case "rider":
		return "/api/v1/rides/" + escaped, nil
	default:
		return "", fmt.Errorf("invalid role %q: must be rider or driver", role)
	}
}

// CurrentRide returns the role's active ride, or nil when the server answers
// {"ride": null}.
func (c *Client) CurrentRide(ctx context.Context, role string) (*Ride, error) {
	path, err := currentRidePath(role)
	if err != nil {
		return nil, err
	}
	var env rideEnvelope
	if err := c.do(ctx, http.MethodGet, path, nil, &env); err != nil {
		return nil, err
	}
	return env.Ride, nil
}

// GetRide fetches a ride by id using the role-appropriate endpoint.
func (c *Client) GetRide(ctx context.Context, role, rideID string) (*Ride, error) {
	path, err := ridePath(role, rideID)
	if err != nil {
		return nil, err
	}
	var env rideEnvelope
	if err := c.do(ctx, http.MethodGet, path, nil, &env); err != nil {
		return nil, err
	}
	if env.Ride == nil {
		return nil, fmt.Errorf("ride %s: response contained no ride", strings.TrimSpace(rideID))
	}
	return env.Ride, nil
}

// UpdateDriverStatus sets the authenticated driver's availability status.
func (c *Client) UpdateDriverStatus(ctx context.Context, status string) error {
	return c.do(ctx, http.MethodPut, "/api/v1/driver/me/status",
		map[string]string{"status": status}, nil)
}

type driverLocationPayload struct {
	Lat     float64 `json:"lat"`
	Lng     float64 `json:"lng"`
	Heading float64 `json:"heading"`
	Speed   float64 `json:"speed"`
}

// PushDriverLocation sends one real driver fix. The server's geofence decides
// whether this advances accepted -> driver_arrived.
func (c *Client) PushDriverLocation(ctx context.Context, lat, lng float64) error {
	return c.do(ctx, http.MethodPut, "/api/v1/geo/driver/location",
		driverLocationPayload{Lat: lat, Lng: lng, Heading: 0, Speed: 0}, nil)
}

// PushRiderLocation sends the rider's current fix.
func (c *Client) PushRiderLocation(ctx context.Context, lat, lng float64) error {
	return c.do(ctx, http.MethodPut, "/api/v1/geo/rider/location",
		map[string]float64{"lat": lat, "lng": lng}, nil)
}

// AcceptRide accepts a dispatched ride as the authenticated driver.
func (c *Client) AcceptRide(ctx context.Context, rideID string) error {
	path, err := ridePath("driver", rideID)
	if err != nil {
		return err
	}
	return c.do(ctx, http.MethodPost, path+"/accept", nil, nil)
}

// AdvanceStatus calls the driver status endpoint. The caller must re-read the
// ride afterwards; the ride in the response is only treated as a sanity check
// that JSON was returned.
func (c *Client) AdvanceStatus(ctx context.Context, rideID, status string) error {
	path, err := ridePath("driver", rideID)
	if err != nil {
		return err
	}
	var env rideEnvelope
	if err := c.do(ctx, http.MethodPut, path+"/status",
		map[string]string{"status": status}, &env); err != nil {
		return err
	}
	if env.Ride == nil {
		return fmt.Errorf("advance ride %s to %s: response contained no ride", rideID, status)
	}
	return nil
}

// CreateRideRequest matches the current handler CreateRide JSON contract.
type CreateRideRequest struct {
	PickupLat      float64 `json:"pickup_lat"`
	PickupLng      float64 `json:"pickup_lng"`
	DropoffLat     float64 `json:"dropoff_lat"`
	DropoffLng     float64 `json:"dropoff_lng"`
	PickupAddress  string  `json:"pickup_address"`
	DropoffAddress string  `json:"dropoff_address"`
	VehicleType    string  `json:"vehicle_type"`
}

// CreateRide creates a ride as the authenticated rider.
func (c *Client) CreateRide(ctx context.Context, req CreateRideRequest) (*Ride, error) {
	var env rideEnvelope
	if err := c.do(ctx, http.MethodPost, "/api/v1/rides", req, &env); err != nil {
		return nil, err
	}
	if env.Ride == nil {
		return nil, errors.New("create ride: response contained no ride")
	}
	return env.Ride, nil
}

// CancelRide cancels through the role's real cancel endpoint.
func (c *Client) CancelRide(ctx context.Context, role, rideID string) (*Ride, error) {
	base, err := ridePath(role, rideID)
	if err != nil {
		return nil, err
	}
	var env rideEnvelope
	if err := c.do(ctx, http.MethodPost, base+"/cancel", map[string]string{"reason_code": "other"}, &env); err != nil {
		return nil, err
	}
	if env.Ride == nil {
		return nil, fmt.Errorf("cancel ride %s: response contained no ride", rideID)
	}
	return env.Ride, nil
}
