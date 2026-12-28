package observability

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"
)

// Trace context HTTP header names (W3C Trace Context).
const (
	TraceParentHeader = "traceparent"
	TraceStateHeader  = "tracestate"
)

// SpanKind identifies the role of a span in the trace tree.
type SpanKind string

const (
	SpanKindInternal SpanKind = "internal"
	SpanKindServer   SpanKind = "server"
	SpanKindClient   SpanKind = "client"
	SpanKindProducer SpanKind = "producer"
	SpanKindConsumer SpanKind = "consumer"
)

// TraceContext is the minimal W3C Trace Context carried by a request or worker
// context. It is wire-compatible with OpenTelemetry's traceparent/tracestate
// headers without requiring the external OTel SDK.
type TraceContext struct {
	TraceID    string
	SpanID     string
	Flags      byte
	TraceState string
	// Sampled reports whether this trace is sampled for span export/observation.
	Sampled bool
}

// Valid reports whether the trace/span ids are well-formed non-zero hex.
func (tc TraceContext) Valid() bool {
	return isHexLen(tc.TraceID, 32) && isZeroSafe(tc.TraceID) &&
		isHexLen(tc.SpanID, 16) && isZeroSafe(tc.SpanID)
}

// TraceParent formats the context as a W3C traceparent header value.
func (tc TraceContext) TraceParent() string {
	if !tc.Valid() {
		return ""
	}
	flags := tc.Flags
	if tc.Sampled {
		flags |= 0x01
	} else {
		flags &^= 0x01
	}
	return fmt.Sprintf("00-%s-%s-%02x", strings.ToLower(tc.TraceID), strings.ToLower(tc.SpanID), flags)
}

// ParseTraceParent parses a W3C traceparent header value. Invalid values are
// rejected so caller-supplied headers cannot inject malformed trace ids.
func ParseTraceParent(header string) (TraceContext, bool) {
	header = strings.TrimSpace(header)
	if header == "" {
		return TraceContext{}, false
	}
	parts := strings.Split(header, "-")
	if len(parts) < 4 {
		return TraceContext{}, false
	}
	version := strings.ToLower(parts[0])
	if len(version) != 2 || !isHex(version) || version == "ff" {
		return TraceContext{}, false
	}
	// Version 00 has exactly 4 fields; future versions may add fields.
	if version == "00" && len(parts) != 4 {
		return TraceContext{}, false
	}
	traceID := strings.ToLower(parts[1])
	spanID := strings.ToLower(parts[2])
	flagsRaw := parts[3]
	if len(flagsRaw) != 2 || !isHex(flagsRaw) {
		return TraceContext{}, false
	}
	if !isHexLen(traceID, 32) || !isZeroSafe(traceID) ||
		!isHexLen(spanID, 16) || !isZeroSafe(spanID) {
		return TraceContext{}, false
	}
	flagsBytes, err := hex.DecodeString(flagsRaw)
	if err != nil || len(flagsBytes) != 1 {
		return TraceContext{}, false
	}
	flags := flagsBytes[0]
	return TraceContext{
		TraceID: traceID,
		SpanID:  spanID,
		Flags:   flags,
		Sampled: flags&0x01 == 1,
	}, true
}

func isHex(s string) bool {
	for _, r := range s {
		isDigit := r >= '0' && r <= '9'
		isHexLetter := r >= 'a' && r <= 'f'
		if !isDigit && !isHexLetter {
			return false
		}
	}
	return true
}

func isHexLen(s string, n int) bool {
	return len(s) == n && isHex(s)
}

func isZeroSafe(s string) bool {
	for _, r := range s {
		if r != '0' {
			return true
		}
	}
	return false
}

// Attribute is a span attribute. Keys and values are sanitized by the tracer
// through the centralized redaction policy before they reach any observer.
type Attribute struct {
	Key   string
	Value any
}

// Attr builds a span attribute.
func Attr(key string, value any) Attribute { return Attribute{Key: key, Value: value} }

// SpanEvent is one point-in-time annotation on a span.
type SpanEvent struct {
	Name       string
	Time       time.Time
	Attributes map[string]any
}

// SpanData is the exported view of a completed span handed to observers.
type SpanData struct {
	TraceID      string
	SpanID       string
	ParentSpanID string
	Name         string
	Kind         SpanKind
	ServiceName  string
	Start        time.Time
	Duration     time.Duration
	Status       string // "ok" or "error"
	Error        string
	Attributes   map[string]any
	Events       []SpanEvent
	Sampled      bool
}

// SpanObserver receives completed sampled spans. Implementations must be cheap
// and non-blocking; a production deployment can plug an OTLP exporter here.
type SpanObserver interface {
	ObserveSpan(data SpanData)
}

// SpanObserverFunc adapts a function to SpanObserver.
type SpanObserverFunc func(data SpanData)

func (f SpanObserverFunc) ObserveSpan(data SpanData) {
	if f != nil {
		f(data)
	}
}

// LogSpanObserver writes completed spans through a structured Logger.
type LogSpanObserver struct {
	Logger *Logger
}

func (o LogSpanObserver) ObserveSpan(data SpanData) {
	logger := o.Logger
	if logger == nil {
		logger = DefaultLogger()
	}
	logger.Info("span", map[string]any{
		"trace_id":     data.TraceID,
		"span_id":      data.SpanID,
		"parent_id":    data.ParentSpanID,
		"name":         data.Name,
		"kind":         string(data.Kind),
		"duration_ms":  float64(data.Duration.Microseconds()) / 1000.0,
		"status":       data.Status,
		"attributes":   data.Attributes,
		"error":        data.Error,
		"service_name": data.ServiceName,
	})
}

// MultiSpanObserver fans a span out to every non-nil observer.
type MultiSpanObserver []SpanObserver

func (m MultiSpanObserver) ObserveSpan(data SpanData) {
	for _, observer := range m {
		if observer != nil {
			observer.ObserveSpan(data)
		}
	}
}

// Tracer creates spans and propagates W3C trace context. It uses parent-based
// sampling with a configurable root ratio; unsampled spans still carry a valid
// trace id for log/metric correlation but are not exported to observers.
type Tracer struct {
	mu          sync.RWMutex
	sampleRatio float64
	serviceName string
	observer    SpanObserver
	now         func() time.Time
}

// NewTracer constructs a tracer. ratio outside [0,1] falls back to the safe
// default (10%).
func NewTracer(serviceName string, sampleRatio float64) *Tracer {
	if math.IsNaN(sampleRatio) || math.IsInf(sampleRatio, 0) || sampleRatio < 0 || sampleRatio > 1 {
		sampleRatio = DefaultTraceSampleRatio
	}
	if strings.TrimSpace(serviceName) == "" {
		serviceName = "ride-hailing-api"
	}
	return &Tracer{
		sampleRatio: sampleRatio,
		serviceName: serviceName,
		now:         time.Now,
	}
}

// SetObserver installs/replaces the span observer.
func (t *Tracer) SetObserver(observer SpanObserver) {
	if t == nil {
		return
	}
	t.mu.Lock()
	t.observer = observer
	t.mu.Unlock()
}

// SetClock overrides the clock (tests).
func (t *Tracer) SetClock(now func() time.Time) {
	if t == nil || now == nil {
		return
	}
	t.mu.Lock()
	t.now = now
	t.mu.Unlock()
}

func (t *Tracer) clock() time.Time {
	t.mu.RLock()
	now := t.now
	t.mu.RUnlock()
	if now == nil {
		return time.Now()
	}
	return now()
}

func (t *Tracer) shouldSample(traceID string) bool {
	t.mu.RLock()
	ratio := t.sampleRatio
	t.mu.RUnlock()
	if ratio >= 1 {
		return true
	}
	if ratio <= 0 {
		return false
	}
	raw, err := hex.DecodeString(traceID)
	if err != nil || len(raw) < 8 {
		return false
	}
	v := binary.BigEndian.Uint64(raw[:8])
	threshold := uint64(ratio * float64(math.MaxUint64))
	return v < threshold
}

type traceContextKey struct{}

// ContextWithTraceContext attaches a trace context to ctx.
func ContextWithTraceContext(ctx context.Context, tc TraceContext) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, traceContextKey{}, tc)
}

// TraceContextFromContext returns the active trace context or false.
func TraceContextFromContext(ctx context.Context) (TraceContext, bool) {
	if ctx == nil {
		return TraceContext{}, false
	}
	tc, ok := ctx.Value(traceContextKey{}).(TraceContext)
	if !ok || !tc.Valid() {
		return TraceContext{}, false
	}
	return tc, true
}

// ContextWithTraceParent extracts a W3C traceparent header into ctx. Invalid
// or absent headers leave ctx unchanged.
func ContextWithTraceParent(ctx context.Context, traceparent string) context.Context {
	tc, ok := ParseTraceParent(traceparent)
	if !ok {
		return ctx
	}
	return ContextWithTraceContext(ctx, tc)
}

// TraceParentFromContext injects the active trace context as a traceparent
// header value, or "" when there is none.
func TraceParentFromContext(ctx context.Context) string {
	tc, ok := TraceContextFromContext(ctx)
	if !ok {
		return ""
	}
	return tc.TraceParent()
}

// Span is an in-flight span.
type Span struct {
	tracer *Tracer
	ctx    TraceContext
	data   SpanData
	mu     sync.Mutex
	ended  bool
}

// StartSpan starts a child span from ctx. If ctx has no valid trace context a
// new root trace is generated. The returned context carries the new span's
// trace context so downstream calls (services, repositories, workers) attach
// as children automatically.
func (t *Tracer) StartSpan(ctx context.Context, name string, kind SpanKind, attrs ...Attribute) (context.Context, *Span) {
	if ctx == nil {
		ctx = context.Background()
	}
	if t == nil {
		t = DefaultTracer()
	}
	parent, hasParent := TraceContextFromContext(ctx)
	traceID := newTraceID()
	spanID := newSpanID()
	sampled := t.shouldSample(traceID)
	parentSpanID := ""
	if hasParent {
		traceID = parent.TraceID
		parentSpanID = parent.SpanID
		// Parent-based sampling: honor the caller's sampled flag.
		sampled = parent.Sampled
	}
	tc := TraceContext{
		TraceID:    traceID,
		SpanID:     spanID,
		TraceState: parent.TraceState,
		Sampled:    sampled,
	}
	if sampled {
		tc.Flags = 0x01
	}
	start := t.clock()
	data := SpanData{
		TraceID:      traceID,
		SpanID:       spanID,
		ParentSpanID: parentSpanID,
		Name:         name,
		Kind:         kind,
		ServiceName:  t.serviceName,
		Start:        start,
		Status:       "ok",
		Attributes:   map[string]any{},
		Sampled:      sampled,
	}
	span := &Span{tracer: t, ctx: tc, data: data}
	for _, attr := range attrs {
		span.SetAttribute(attr.Key, attr.Value)
	}
	ctx = ContextWithTraceContext(ctx, tc)
	return ctx, span
}

// SpanContext returns the span's trace context.
func (s *Span) SpanContext() TraceContext {
	if s == nil {
		return TraceContext{}
	}
	return s.ctx
}

// TraceID returns the span's trace id (empty for nil span).
func (s *Span) TraceID() string {
	if s == nil {
		return ""
	}
	return s.ctx.TraceID
}

// SetAttribute records a redacted attribute on the span. Sensitive keys and
// card/credential-shaped string values are replaced by Redacted.
func (s *Span) SetAttribute(key string, value any) {
	if s == nil {
		return
	}
	safe := RedactValue(key, value)
	s.mu.Lock()
	if !s.ended {
		if s.data.Attributes == nil {
			s.data.Attributes = map[string]any{}
		}
		s.data.Attributes[key] = safe
	}
	s.mu.Unlock()
}

// AddEvent records a redacted point-in-time event on the span.
func (s *Span) AddEvent(name string, attrs ...Attribute) {
	if s == nil {
		return
	}
	event := SpanEvent{
		Name:       RedactString(name),
		Time:       s.tracer.clock(),
		Attributes: map[string]any{},
	}
	for _, attr := range attrs {
		event.Attributes[attr.Key] = RedactValue(attr.Key, attr.Value)
	}
	s.mu.Lock()
	if !s.ended {
		s.data.Events = append(s.data.Events, event)
	}
	s.mu.Unlock()
}

// End completes the span and notifies the observer when sampled. It is
// idempotent. A non-nil err marks the span status error without exposing the
// raw error text unredacted.
func (s *Span) End(err error) {
	if s == nil {
		return
	}
	now := s.tracer.clock()
	s.mu.Lock()
	if s.ended {
		s.mu.Unlock()
		return
	}
	s.ended = true
	if err != nil {
		s.data.Status = "error"
		s.data.Error = RedactString(err.Error())
	}
	s.data.Duration = now.Sub(s.data.Start)
	data := s.data
	if data.Attributes == nil {
		data.Attributes = map[string]any{}
	}
	s.mu.Unlock()

	if !data.Sampled {
		return
	}
	s.tracer.mu.RLock()
	observer := s.tracer.observer
	s.tracer.mu.RUnlock()
	if observer != nil {
		observer.ObserveSpan(data)
	}
}

// Finish is a convenience helper for use inside defers: it ends the span with
// err.
func Finish(span *Span, err error) {
	if span != nil {
		span.End(err)
	}
}

func newTraceID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		binary.BigEndian.PutUint64(b[8:], uint64(time.Now().UnixNano()))
	}
	for allZero(b) {
		b[len(b)-1] = 1
	}
	return hex.EncodeToString(b)
}

func newSpanID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		binary.BigEndian.PutUint64(b, uint64(time.Now().UnixNano()))
	}
	for allZero(b) {
		b[len(b)-1] = 1
	}
	return hex.EncodeToString(b)
}

func allZero(b []byte) bool {
	for _, v := range b {
		if v != 0 {
			return false
		}
	}
	return true
}
