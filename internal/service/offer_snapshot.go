package service

import (
	"log"
	"math"
	"sort"
	"strings"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// offerAreaLabelRadiusM is the locked radius (1.5 km) for the coarse
// pre-accept area label derived from the nearest named seeded place
// (api_plans/[offer]_driver_offer_snapshot.md). No street-address fallback.
const offerAreaLabelRadiusM = 1500

// AreaLabeler resolves a coarse area label for a coordinate before the driver
// accepts the ride. It must never return an exact street address; an empty
// label (with nil error) means no named place was found and the field is
// omitted from the offer snapshot. A nil AreaLabeler disables labels.
type AreaLabeler interface {
	LabelArea(lat, lng float64) (string, error)
}

// PlacesAreaLabeler is the seeded-places-backed AreaLabeler: it asks the places
// repository for the nearest place within 1.5 km and returns only its Name
// (never its Address), omitting when no named place is close enough.
type PlacesAreaLabeler struct {
	repo    repository.PlacesRepository
	radiusM float64
}

// NewPlacesAreaLabeler builds an AreaLabeler over the existing places
// repository. A nil repository is safe and yields no labels.
func NewPlacesAreaLabeler(repo repository.PlacesRepository) *PlacesAreaLabeler {
	return &PlacesAreaLabeler{repo: repo, radiusM: offerAreaLabelRadiusM}
}

// LabelArea returns the nearest named seeded place within 1.5 km, or "" when
// none exists. Repository errors propagate so the snapshot builder can log and
// omit the label without failing the offer.
func (l *PlacesAreaLabeler) LabelArea(lat, lng float64) (string, error) {
	if l == nil || l.repo == nil {
		return "", nil
	}
	radius := l.radiusM
	if radius <= 0 {
		radius = offerAreaLabelRadiusM
	}
	nearest, err := l.repo.ReverseGeocode(lat, lng, radius)
	if err != nil {
		return "", err
	}
	if nearest == nil {
		return "", nil
	}
	return strings.TrimSpace(nearest.Name), nil
}

// OfferSnapshot is the additive, privacy-safe `data` payload of a `ride.offer`
// WebSocket frame (api_plans/[offer]_driver_offer_snapshot.md). It deliberately
// carries no exact addresses, coordinates or route geometry: those remain
// available only after accept through the existing ride read. Every optional
// field is a pointer/omitempty so unavailable values are omitted rather than
// fabricated (no 300/0 ETA placeholders).
type OfferSnapshot struct {
	RideID              string `json:"ride_id"`
	ExpiresAt           string `json:"expires_at"`
	OfferTimeoutSeconds int    `json:"offer_timeout_seconds"`

	PickupAreaLabel  string `json:"pickup_area_label,omitempty"`
	DropoffAreaLabel string `json:"dropoff_area_label,omitempty"`

	PickupDistanceM  *int `json:"pickup_distance_m,omitempty"`
	PickupETASeconds *int `json:"pickup_eta_seconds,omitempty"`
	TripDistanceM    *int `json:"trip_distance_m,omitempty"`
	TripETASeconds   *int `json:"trip_eta_seconds,omitempty"`

	// StopsCount counts non-destination intermediate stops; a direct ride
	// sends 0. Omitted only when the stop list itself could not be loaded.
	StopsCount *int `json:"stops_count,omitempty"`

	// Driver payout is server-computed in integer minor units (same
	// commission/rounding formula as the completion ledger credit); all three
	// fields are omitted together when currency/minor-unit precision is
	// unavailable. No rider payment/tip data is included.
	PayoutAmountMinor *int64 `json:"payout_amount_minor,omitempty"`
	Currency          string `json:"currency,omitempty"`
	MinorUnitExponent *int   `json:"minor_unit_exponent,omitempty"`
}

// OfferSnapshotBase is the per-ride portion of an offer snapshot (trip route,
// stops count, area labels and payout). Dispatch computes it ONCE per ride per
// dispatch attempt; Build combines it with the per-candidate pickup route and
// the candidate's timer deadline.
type OfferSnapshotBase struct {
	RideID            string
	PickupLat         float64
	PickupLng         float64
	PickupAreaLabel   string
	DropoffAreaLabel  string
	StopsCount        *int
	TripDistanceM     *int
	TripETASeconds    *int
	PayoutAmountMinor *int64
	Currency          string
	MinorUnitExponent *int
}

// OfferSnapshotBuilder builds ride.offer payloads from a fresh ride, its stops,
// the routing service and the optional area labeler.
type OfferSnapshotBuilder struct {
	navSvc      *NavigationService
	areaLabeler AreaLabeler
}

// NewOfferSnapshotBuilder constructs a builder. Both navSvc and labeler are
// optional: missing routing/places simply omit the corresponding fields.
func NewOfferSnapshotBuilder(navSvc *NavigationService, areaLabeler AreaLabeler) *OfferSnapshotBuilder {
	return &OfferSnapshotBuilder{navSvc: navSvc, areaLabeler: areaLabeler}
}

// BuildBase computes the per-ride snapshot fields once per dispatch attempt:
// expansion of the ordered itinerary pickup → intermediate stops… → dropoff
// into trip distance/ETA, the intermediate stop count, coarse area labels and
// the server-computed payout. Route/label failures are logged and omitted;
// this function never fails.
func (b *OfferSnapshotBuilder) BuildBase(ride *model.Ride, stops []model.RideStop, stopsLoaded bool, commissionRate float64) OfferSnapshotBase {
	base := OfferSnapshotBase{}
	if ride == nil {
		return base
	}
	base.RideID = ride.ID
	base.PickupLat = ride.PickupLat
	base.PickupLng = ride.PickupLng

	base.PickupAreaLabel = b.labelArea("pickup", ride.ID, ride.PickupLat, ride.PickupLng)
	base.DropoffAreaLabel = b.labelArea("dropoff", ride.ID, ride.DropoffLat, ride.DropoffLng)

	base.PayoutAmountMinor, base.Currency, base.MinorUnitExponent = offerPayout(ride, commissionRate)

	if !stopsLoaded {
		// The stop list is unknown: do not fabricate stops_count or infer a
		// direct route that may be missing waypoints.
		return base
	}

	intermediate := orderedIntermediateStops(stops)
	stopCount := len(intermediate)
	base.StopsCount = &stopCount

	if b == nil || b.navSvc == nil {
		return base
	}
	waypoints := make([]model.LatLng, 0, stopCount+2)
	waypoints = append(waypoints, model.LatLng{Lat: ride.PickupLat, Lng: ride.PickupLng})
	for _, stop := range intermediate {
		waypoints = append(waypoints, model.LatLng{Lat: stop.Lat, Lng: stop.Lng})
	}
	waypoints = append(waypoints, model.LatLng{Lat: ride.DropoffLat, Lng: ride.DropoffLng})

	route, err := b.navSvc.GetItineraryRoute(waypoints)
	if err != nil {
		log.Printf("ride %s: offer snapshot trip route unavailable (omitting trip metrics): %v", ride.ID, err)
		return base
	}
	if route == nil {
		return base
	}
	distance := route.DistanceMeters
	duration := route.DurationSecs
	base.TripDistanceM = &distance
	base.TripETASeconds = &duration
	return base
}

// Build combines the cached per-ride base with one candidate's pickup route
// (candidate position → pickup) and the absolute server timer deadline. A
// missing/erroring pickup route omits the pickup distance/ETA only; it never
// fails the offer send.
func (b *OfferSnapshotBuilder) Build(base OfferSnapshotBase, candidate *model.NearbyDriverResult, expiresAt time.Time, timeout time.Duration) OfferSnapshot {
	snapshot := OfferSnapshot{
		RideID:              base.RideID,
		ExpiresAt:           expiresAt.UTC().Format(time.RFC3339Nano),
		OfferTimeoutSeconds: offerTimeoutSeconds(timeout),
		PickupAreaLabel:     base.PickupAreaLabel,
		DropoffAreaLabel:    base.DropoffAreaLabel,
		TripDistanceM:       base.TripDistanceM,
		TripETASeconds:      base.TripETASeconds,
		StopsCount:          base.StopsCount,
		PayoutAmountMinor:   base.PayoutAmountMinor,
		Currency:            base.Currency,
		MinorUnitExponent:   base.MinorUnitExponent,
	}
	if b == nil || b.navSvc == nil || candidate == nil {
		return snapshot
	}
	route, err := b.navSvc.GetRoute(candidate.Lat, candidate.Lng, base.PickupLat, base.PickupLng)
	if err != nil {
		log.Printf("ride %s: offer snapshot pickup route unavailable for driver %s (omitting pickup metrics): %v",
			base.RideID, candidate.DriverID, err)
		return snapshot
	}
	if route == nil {
		return snapshot
	}
	distance := route.DistanceMeters
	duration := route.DurationSecs
	snapshot.PickupDistanceM = &distance
	snapshot.PickupETASeconds = &duration
	return snapshot
}

func (b *OfferSnapshotBuilder) labelArea(kind, rideID string, lat, lng float64) string {
	if b == nil || b.areaLabeler == nil {
		return ""
	}
	label, err := b.areaLabeler.LabelArea(lat, lng)
	if err != nil {
		log.Printf("ride %s: offer snapshot %s area label unavailable (omitting label): %v", rideID, kind, err)
		return ""
	}
	return strings.TrimSpace(label)
}

// orderedIntermediateStops returns only non-destination stops in visit order.
func orderedIntermediateStops(stops []model.RideStop) []model.RideStop {
	out := make([]model.RideStop, 0, len(stops))
	for _, stop := range stops {
		if stop.Kind == model.DestinationKind {
			continue
		}
		out = append(out, stop)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Sequence < out[j].Sequence })
	return out
}

// offerTimeoutSeconds turns the timer TTL into a positive integer total
// seconds (the locked offer_timeout_seconds contract).
func offerTimeoutSeconds(timeout time.Duration) int {
	seconds := int(math.Ceil(timeout.Seconds()))
	if seconds <= 0 {
		return 1
	}
	return seconds
}

// offerPayout computes the server-owned estimated driver payout in integer
// minor units using the exact completion-credit formula
// round(total_fare × (1 − commission) × 100). It returns nils when currency or
// minor-unit precision is unavailable (or the inputs are unusable), so the
// offer payload omits all payout fields instead of guessing.
func offerPayout(ride *model.Ride, commissionRate float64) (*int64, string, *int) {
	if ride == nil || ride.FareCurrency == nil {
		return nil, "", nil
	}
	rawCurrency := strings.TrimSpace(*ride.FareCurrency)
	if rawCurrency == "" {
		return nil, "", nil
	}
	currency, err := model.CanonicalCurrency(rawCurrency)
	if err != nil {
		log.Printf("ride %s: offer snapshot omitting payout: unusable fare currency %q: %v", ride.ID, rawCurrency, err)
		return nil, "", nil
	}
	exponent, err := model.CurrencyMinorUnitExponent(currency)
	if err != nil {
		log.Printf("ride %s: offer snapshot omitting payout: minor-unit exponent unavailable for %q: %v", ride.ID, currency, err)
		return nil, "", nil
	}
	if math.IsNaN(commissionRate) || math.IsInf(commissionRate, 0) || commissionRate < 0 || commissionRate > 1 {
		log.Printf("ride %s: offer snapshot omitting payout: invalid commission rate %v", ride.ID, commissionRate)
		return nil, "", nil
	}
	if math.IsNaN(ride.TotalFare) || math.IsInf(ride.TotalFare, 0) || ride.TotalFare < 0 {
		log.Printf("ride %s: offer snapshot omitting payout: unusable fare total %v", ride.ID, ride.TotalFare)
		return nil, "", nil
	}
	raw := ride.TotalFare * (1 - commissionRate) * 100
	if math.IsNaN(raw) || math.IsInf(raw, 0) || raw < 0 || raw > float64(math.MaxInt64) {
		log.Printf("ride %s: offer snapshot omitting payout: unusable computed payout %v", ride.ID, raw)
		return nil, "", nil
	}
	amount := int64(math.Round(raw))
	return &amount, currency, &exponent
}
