package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/gorilla/websocket"
)

const (
	testPassword    = "SuperSecretPass1"
	testDriverToken = "secret-token-driver-abc123"
	testRiderToken  = "secret-token-rider-xyz789"
	testRideID      = "d0000000-0000-0000-0000-0000000000aa"
	testPickupLat   = 9.9333
	testPickupLng   = -84.0833
	testDropLat     = 9.9360
	testDropLng     = -84.0500
)

type latLng struct {
	Lat float64
	Lng float64
}

type forceError struct {
	Status  int
	Code    string
	Message string
}

// fakeAPI is a public-API test double with a minimal honest ride state machine
// and a toggleable proximity geofence. It deliberately registers no arrival or
// dev force route, so any attempt to use one gets a 404 and is recorded.
type fakeAPI struct {
	t      *testing.T
	server *httptest.Server
	mux    *http.ServeMux

	mu                 sync.Mutex
	ride               *Ride
	geofenceAfterFixes int
	geofenceFixCount   int
	fixes              []latLng
	riderLocation      *latLng
	statusUpdates      []string
	acceptCalls        int
	cancelCalls        int
	logins             []string
	requests           []string
	forceErrors        map[string]forceError
	createBody         map[string]any
	createRequest      CreateRideRequest
	rideSequence       int
	noOpAccept         bool
	noOpStatus         bool
	wsConnects         int
	wsPings            int
}

func newFakeAPI(t *testing.T) *fakeAPI {
	t.Helper()
	f := &fakeAPI{
		t:           t,
		mux:         http.NewServeMux(),
		forceErrors: map[string]forceError{},
		ride: &Ride{
			ID:             testRideID,
			RiderID:        "a0000000-0000-0000-0000-000000000001",
			DriverID:       strPtr("b0000000-0000-0000-0000-000000000001"),
			Status:         StatusPending,
			PickupLat:      testPickupLat,
			PickupLng:      testPickupLng,
			DropoffLat:     testDropLat,
			DropoffLng:     testDropLng,
			PickupAddress:  "Sabana Park",
			DropoffAddress: "UCR",
			VehicleType:    "sedan",
		},
	}
	f.registerRoutes()
	f.server = httptest.NewServer(f)
	t.Cleanup(f.server.Close)
	return f
}

func strPtr(s string) *string { return &s }

func (f *fakeAPI) URL() string { return f.server.URL }

func (f *fakeAPI) setRide(status string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.ride == nil {
		f.ride = &Ride{ID: testRideID, PickupLat: testPickupLat, PickupLng: testPickupLng, DropoffLat: testDropLat, DropoffLng: testDropLng}
	}
	f.ride.Status = status
}

func (f *fakeAPI) setRideID(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ride.ID = id
}

func (f *fakeAPI) clearRide() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ride = nil
}

func (f *fakeAPI) setGeofenceAfterFixes(n int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.geofenceAfterFixes = n
	f.geofenceFixCount = 0
}

func (f *fakeAPI) setNoOpAccept(v bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.noOpAccept = v
}

func (f *fakeAPI) setNoOpStatus(v bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.noOpStatus = v
}

func (f *fakeAPI) forceError(method, path string, status int, code, message string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.forceErrors[method+" "+path] = forceError{Status: status, Code: code, Message: message}
}

func (f *fakeAPI) status() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.ride == nil {
		return ""
	}
	return f.ride.Status
}

func (f *fakeAPI) fixesCopy() []latLng {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]latLng(nil), f.fixes...)
}

func (f *fakeAPI) statusUpdatesCopy() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.statusUpdates...)
}

func (f *fakeAPI) requestsCopy() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.requests...)
}

func (f *fakeAPI) counts() (accept, cancel int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.acceptCalls, f.cancelCalls
}

func (f *fakeAPI) createSnapshot() (map[string]any, CreateRideRequest, *latLng) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var bodyCopy map[string]any
	if f.createBody != nil {
		bodyCopy = make(map[string]any, len(f.createBody))
		for k, v := range f.createBody {
			bodyCopy[k] = v
		}
	}
	var riderLoc *latLng
	if f.riderLocation != nil {
		c := *f.riderLocation
		riderLoc = &c
	}
	return bodyCopy, f.createRequest, riderLoc
}

func (f *fakeAPI) wsCounts() (connects, pings int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.wsConnects, f.wsPings
}

func (f *fakeAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	key := r.Method + " " + r.URL.Path
	f.mu.Lock()
	f.requests = append(f.requests, key)
	forced, hasForced := f.forceErrors[key]
	f.mu.Unlock()
	if hasForced {
		f.fail(w, forced.Status, forced.Code, forced.Message)
		return
	}
	f.mux.ServeHTTP(w, r)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func (f *fakeAPI) fail(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{"code": code, "message": message},
	})
}

func (f *fakeAPI) bearerRole(r *http.Request) (string, bool) {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") {
		return "", false
	}
	switch strings.TrimSpace(strings.TrimPrefix(auth, "Bearer ")) {
	case testDriverToken:
		return "driver", true
	case testRiderToken:
		return "rider", true
	default:
		return "", false
	}
}

func (f *fakeAPI) requireRole(w http.ResponseWriter, r *http.Request, role string) bool {
	got, ok := f.bearerRole(r)
	if !ok {
		f.fail(w, http.StatusUnauthorized, "UNAUTHORIZED", "authentication required")
		return false
	}
	if role != "" && got != role {
		f.fail(w, http.StatusForbidden, "FORBIDDEN", "forbidden")
		return false
	}
	return true
}

func activeRideStatus(status string) bool {
	switch status {
	case StatusPending, StatusAccepted, StatusDriverArrived, StatusInProgress:
		return true
	default:
		return false
	}
}

func (f *fakeAPI) registerRoutes() {
	m := f.mux

	m.HandleFunc("POST /api/v1/auth/login", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Email    string `json:"email"`
			Password string `json:"password"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			f.fail(w, http.StatusBadRequest, "BAD_REQUEST", "malformed request body")
			return
		}
		if req.Password != testPassword {
			f.fail(w, http.StatusUnauthorized, "UNAUTHORIZED", "invalid credentials")
			return
		}
		var role, token string
		switch {
		case strings.HasPrefix(req.Email, "driver"):
			role, token = "driver", testDriverToken
		case strings.HasPrefix(req.Email, "rider"):
			role, token = "rider", testRiderToken
		default:
			f.fail(w, http.StatusUnauthorized, "UNAUTHORIZED", "invalid credentials")
			return
		}
		f.mu.Lock()
		f.logins = append(f.logins, req.Email)
		f.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{
			"access_token": token,
			"user": map[string]string{
				"id":    role + "-user-id",
				"email": req.Email,
				"role":  role,
			},
		})
	})

	m.HandleFunc("GET /api/v1/driver/me", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "driver") {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"driver": map[string]string{"status": "online"}})
	})

	m.HandleFunc("GET /api/v1/rider/me", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "rider") {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"rider": map[string]string{"status": "active"}})
	})

	m.HandleFunc("PUT /api/v1/driver/me/status", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "driver") {
			return
		}
		var req struct {
			Status string `json:"status"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			f.fail(w, http.StatusBadRequest, "BAD_REQUEST", "malformed request body")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"driver": map[string]string{"status": req.Status}})
	})

	m.HandleFunc("PUT /api/v1/geo/driver/location", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "driver") {
			return
		}
		var req struct {
			Lat     float64 `json:"lat"`
			Lng     float64 `json:"lng"`
			Heading float64 `json:"heading"`
			Speed   float64 `json:"speed"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			f.fail(w, http.StatusBadRequest, "BAD_REQUEST", "malformed request body")
			return
		}
		f.mu.Lock()
		f.fixes = append(f.fixes, latLng{Lat: req.Lat, Lng: req.Lng})
		if f.ride != nil && f.ride.Status == StatusAccepted && f.geofenceAfterFixes > 0 &&
			abs(req.Lat-f.ride.PickupLat) < 1e-6 && abs(req.Lng-f.ride.PickupLng) < 1e-6 {
			f.geofenceFixCount++
			if f.geofenceFixCount >= f.geofenceAfterFixes {
				f.ride.Status = StatusDriverArrived
			}
		}
		f.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	})

	m.HandleFunc("PUT /api/v1/geo/rider/location", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "rider") {
			return
		}
		var req struct {
			Lat float64 `json:"lat"`
			Lng float64 `json:"lng"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			f.fail(w, http.StatusBadRequest, "BAD_REQUEST", "malformed request body")
			return
		}
		f.mu.Lock()
		f.riderLocation = &latLng{Lat: req.Lat, Lng: req.Lng}
		f.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	})

	m.HandleFunc("GET /api/v1/rides/current", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "") {
			return
		}
		f.currentRide(w)
	})

	m.HandleFunc("GET /api/v1/driver/rides/current", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "driver") {
			return
		}
		f.currentRide(w)
	})

	m.HandleFunc("GET /api/v1/rides/{id}", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "") {
			return
		}
		f.getRideByID(w, r.PathValue("id"))
	})

	m.HandleFunc("GET /api/v1/driver/rides/{id}", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "driver") {
			return
		}
		f.getRideByID(w, r.PathValue("id"))
	})

	m.HandleFunc("POST /api/v1/driver/rides/{id}/accept", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "driver") {
			return
		}
		id := r.PathValue("id")
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.ride == nil || f.ride.ID != id {
			f.fail(w, http.StatusNotFound, "NOT_FOUND", "ride not found")
			return
		}
		if f.ride.Status != StatusPending {
			f.fail(w, http.StatusConflict, "CONFLICT", "ride already accepted")
			return
		}
		f.acceptCalls++
		if !f.noOpAccept {
			f.ride.Status = StatusAccepted
			f.ride.DriverID = strPtr("b0000000-0000-0000-0000-000000000001")
		}
		writeJSON(w, http.StatusOK, map[string]string{"message": "ride accepted"})
	})

	m.HandleFunc("PUT /api/v1/driver/rides/{id}/status", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "driver") {
			return
		}
		id := r.PathValue("id")
		var req struct {
			Status string `json:"status"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			f.fail(w, http.StatusBadRequest, "BAD_REQUEST", "malformed request body")
			return
		}
		validTransitions := map[string][]string{
			StatusPending:       {StatusAccepted, StatusCancelled, StatusNoDriverAvailable},
			StatusAccepted:      {StatusDriverArrived, StatusCancelled},
			StatusDriverArrived: {StatusInProgress, StatusCancelled},
			StatusInProgress:    {StatusCompleted},
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.ride == nil || f.ride.ID != id {
			f.fail(w, http.StatusNotFound, "NOT_FOUND", "ride not found")
			return
		}
		allowed := false
		for _, s := range validTransitions[f.ride.Status] {
			if s == req.Status {
				allowed = true
				break
			}
		}
		if !allowed {
			f.fail(w, http.StatusBadRequest, "BAD_REQUEST", "invalid status transition")
			return
		}
		f.statusUpdates = append(f.statusUpdates, req.Status)
		if !f.noOpStatus {
			f.ride.Status = req.Status
		}
		rideCopy := *f.ride
		writeJSON(w, http.StatusOK, map[string]any{"ride": &rideCopy})
	})

	m.HandleFunc("POST /api/v1/driver/rides/{id}/cancel", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "driver") {
			return
		}
		f.cancelRide(w, r.PathValue("id"))
	})

	m.HandleFunc("POST /api/v1/rides/{id}/cancel", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "rider") {
			return
		}
		f.cancelRide(w, r.PathValue("id"))
	})

	m.HandleFunc("POST /api/v1/rides", func(w http.ResponseWriter, r *http.Request) {
		if !f.requireRole(w, r, "rider") {
			return
		}
		var raw map[string]any
		if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
			f.fail(w, http.StatusBadRequest, "BAD_REQUEST", "malformed request body")
			return
		}
		encoded, _ := json.Marshal(raw)
		var req CreateRideRequest
		if err := json.Unmarshal(encoded, &req); err != nil {
			f.fail(w, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride request")
			return
		}
		f.mu.Lock()
		f.createBody = raw
		f.createRequest = req
		f.rideSequence++
		id := fmt.Sprintf("ride-created-%d", f.rideSequence)
		f.ride = &Ride{
			ID:             id,
			RiderID:        "a0000000-0000-0000-0000-000000000001",
			Status:         StatusPending,
			PickupLat:      req.PickupLat,
			PickupLng:      req.PickupLng,
			DropoffLat:     req.DropoffLat,
			DropoffLng:     req.DropoffLng,
			PickupAddress:  req.PickupAddress,
			DropoffAddress: req.DropoffAddress,
			VehicleType:    req.VehicleType,
		}
		rideCopy := *f.ride
		f.mu.Unlock()
		writeJSON(w, http.StatusCreated, map[string]any{"ride": &rideCopy, "stops": []any{}})
	})

	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	m.HandleFunc("GET /ws", func(w http.ResponseWriter, r *http.Request) {
		token := r.URL.Query().Get("access_token")
		if token != testDriverToken && token != testRiderToken {
			f.fail(w, http.StatusUnauthorized, "UNAUTHORIZED", "authentication required")
			return
		}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		f.mu.Lock()
		f.wsConnects++
		f.mu.Unlock()
		for {
			_, msg, err := conn.ReadMessage()
			if err != nil {
				return
			}
			if strings.Contains(string(msg), `"ping"`) {
				f.mu.Lock()
				f.wsPings++
				f.mu.Unlock()
				_ = conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"pong"}`))
			}
		}
	})
}

func (f *fakeAPI) currentRide(w http.ResponseWriter) {
	f.mu.Lock()
	var ride *Ride
	if f.ride != nil && activeRideStatus(f.ride.Status) {
		c := *f.ride
		ride = &c
	}
	f.mu.Unlock()
	if ride == nil {
		writeJSON(w, http.StatusOK, map[string]any{"ride": nil, "stops": []any{}})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ride": ride, "stops": []any{}})
}

func (f *fakeAPI) getRideByID(w http.ResponseWriter, id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.ride == nil || f.ride.ID != id {
		f.fail(w, http.StatusNotFound, "NOT_FOUND", "ride not found")
		return
	}
	rideCopy := *f.ride
	writeJSON(w, http.StatusOK, map[string]any{"ride": &rideCopy, "stops": []any{}})
}

func (f *fakeAPI) cancelRide(w http.ResponseWriter, id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.ride == nil || f.ride.ID != id {
		f.fail(w, http.StatusNotFound, "NOT_FOUND", "ride not found")
		return
	}
	if f.ride.Status == StatusCancelled {
		rideCopy := *f.ride
		writeJSON(w, http.StatusOK, map[string]any{"ride": &rideCopy})
		return
	}
	switch f.ride.Status {
	case StatusPending, StatusAccepted, StatusDriverArrived:
		f.cancelCalls++
		f.ride.Status = StatusCancelled
		rideCopy := *f.ride
		writeJSON(w, http.StatusOK, map[string]any{"ride": &rideCopy})
	default:
		f.fail(w, http.StatusConflict, "CONFLICT", "ride can no longer be cancelled")
	}
}

func abs(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}
