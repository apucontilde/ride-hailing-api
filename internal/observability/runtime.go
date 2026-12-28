package observability

import (
	"context"
	"sync"
)

// DefaultTraceSampleRatio is TRACE_SAMPLE_RATIO's shipped default: 10% of root
// traces are sampled. Parent-based sampling still honors an upstream sampled
// decision, and every request keeps a trace id for log/metric correlation.
const DefaultTraceSampleRatio = 0.1

// Options configures a Runtime.
type Options struct {
	LogFormat        string
	TraceSampleRatio float64
	ServiceName      string
	// Metrics optionally overrides the registry. nil uses DefaultMetrics().
	Metrics *Registry
	// Logger optionally overrides the structured logger.
	Logger *Logger
	// Tracer optionally overrides the tracer.
	Tracer *Tracer
	// LogSpans installs the structured span logger observer (opt-in; useful
	// locally or when no OTLP exporter is wired).
	LogSpans bool
}

// Runtime groups the process's observability handles. A runtime is attached to
// request contexts by the HTTP middleware so handlers/services/tracing share
// one logger/tracer/metrics registry.
type Runtime struct {
	logger  *Logger
	tracer  *Tracer
	metrics *Registry
}

// NewRuntime builds a runtime from Options.
func NewRuntime(opts Options) *Runtime {
	format := opts.LogFormat
	ratio := opts.TraceSampleRatio
	logger := opts.Logger
	if logger == nil {
		logger = NewLogger(format)
	}
	tracer := opts.Tracer
	if tracer == nil {
		tracer = NewTracer(opts.ServiceName, ratio)
	}
	metrics := opts.Metrics
	if metrics == nil {
		metrics = DefaultMetrics()
	}
	if opts.LogSpans && tracer != nil {
		tracer.SetObserver(MultiSpanObserver{LogSpanObserver{Logger: logger}, observerFrom(tracer)})
	}
	return &Runtime{logger: logger, tracer: tracer, metrics: metrics}
}

func observerFrom(t *Tracer) SpanObserver {
	t.mu.RLock()
	defer t.mu.RUnlock()
	return t.observer
}

// Logger returns the runtime logger (nil-safe fallback to DefaultLogger).
func (r *Runtime) Logger() *Logger {
	if r == nil || r.logger == nil {
		return DefaultLogger()
	}
	return r.logger
}

// Tracer returns the runtime tracer (nil-safe fallback to DefaultTracer).
func (r *Runtime) Tracer() *Tracer {
	if r == nil || r.tracer == nil {
		return DefaultTracer()
	}
	return r.tracer
}

// Metrics returns the runtime registry (nil-safe fallback to DefaultMetrics).
func (r *Runtime) Metrics() *Registry {
	if r == nil || r.metrics == nil {
		return DefaultMetrics()
	}
	return r.metrics
}

// SetSpanObserver installs the runtime tracer observer.
func (r *Runtime) SetSpanObserver(observer SpanObserver) {
	if r == nil {
		return
	}
	r.Tracer().SetObserver(observer)
}

// SetLogger replaces the runtime logger (tests/bootstrap).
func (r *Runtime) SetLogger(logger *Logger) {
	if r == nil || logger == nil {
		return
	}
	r.logger = logger
}

// SetMetrics replaces the runtime metrics registry (tests/bootstrap).
func (r *Runtime) SetMetrics(metrics *Registry) {
	if r == nil || metrics == nil {
		return
	}
	r.metrics = metrics
}

var (
	defaultRuntimeOnce sync.Once
	defaultRuntime     *Runtime
)

func initDefaultRuntime() {
	defaultRuntime = &Runtime{
		logger:  NewLogger(LogFormatText),
		tracer:  NewTracer("ride-hailing-api", DefaultTraceSampleRatio),
		metrics: NewRegistry(),
	}
}

// DefaultRuntime returns the process-wide fallback runtime.
func DefaultRuntime() *Runtime {
	defaultRuntimeOnce.Do(initDefaultRuntime)
	return defaultRuntime
}

// DefaultLogger returns the default text logger.
func DefaultLogger() *Logger { return DefaultRuntime().Logger() }

// DefaultTracer returns the default tracer.
func DefaultTracer() *Tracer { return DefaultRuntime().Tracer() }

// DefaultRuntimeWithLogger/Tracer helpers are intentionally not exposed; use
// NewRuntime for isolated test runtimes and WithRuntime for context injection.

type runtimeContextKey struct{}

// WithRuntime attaches a Runtime to ctx.
func WithRuntime(ctx context.Context, rt *Runtime) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if rt == nil {
		return ctx
	}
	return context.WithValue(ctx, runtimeContextKey{}, rt)
}

// RuntimeFromContext returns the context's runtime or the process default.
func RuntimeFromContext(ctx context.Context) *Runtime {
	if ctx != nil {
		if rt, ok := ctx.Value(runtimeContextKey{}).(*Runtime); ok && rt != nil {
			return rt
		}
	}
	return DefaultRuntime()
}

// StartSpan starts a span using the runtime attached to ctx.
func StartSpan(ctx context.Context, name string, kind SpanKind, attrs ...Attribute) (context.Context, *Span) {
	rt := RuntimeFromContext(ctx)
	return rt.Tracer().StartSpan(ctx, name, kind, attrs...)
}

// Counter returns a counter handle from the context's runtime metrics.
func Counter(ctx context.Context, name, help string, labelNames ...string) *CounterHandle {
	return RuntimeFromContext(ctx).Metrics().Counter(name, help, labelNames...)
}

// Gauge returns a gauge handle from the context's runtime metrics.
func Gauge(ctx context.Context, name, help string, labelNames ...string) *GaugeHandle {
	return RuntimeFromContext(ctx).Metrics().Gauge(name, help, labelNames...)
}

// Histogram returns a histogram handle from the context's runtime metrics.
func Histogram(ctx context.Context, name, help string, buckets []float64, labelNames ...string) *HistogramHandle {
	return RuntimeFromContext(ctx).Metrics().Histogram(name, help, buckets, labelNames...)
}

// RecordAuditWriteFailure increments the audit failure metric on rt (or the
// default runtime when nil). Audit write failures must be observable and are
// never silent even when the primary action succeeded.
func RecordAuditWriteFailure(rt *Runtime) {
	if rt == nil {
		rt = DefaultRuntime()
	}
	rt.Metrics().Counter("audit_write_failures_total", "Audit log write failures (primary action may have succeeded)").Inc(nil)
}
