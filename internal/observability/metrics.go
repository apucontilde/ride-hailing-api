package observability

import (
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// DefaultHistogramBuckets are the request/business latency buckets in seconds
// used by the HTTP middleware and worker metrics.
var DefaultHistogramBuckets = []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}

// Registry is a small in-process metrics registry with Prometheus text
// exposition. It intentionally adds no external dependency/service. Label
// values are constrained through RedactMetricLabel so secrets/PANs cannot leak
// into labels and long arbitrary values cannot explode cardinality.
type Registry struct {
	mu         sync.RWMutex
	families   map[string]*metricFamily
	familyList []string
}

type metricFamily struct {
	name       string
	help       string
	kind       string // counter | gauge | histogram
	labelNames []string
	buckets    []float64

	mu     sync.RWMutex
	series map[string]*metricSeries
	order  []string
}

type metricSeries struct {
	labels    map[string]string
	value     float64
	buckets   []uint64 // histogram cumulative counts per bucket
	sum       float64
	count     uint64
	histogram bool
}

// NewRegistry creates an empty metrics registry.
func NewRegistry() *Registry {
	return &Registry{families: make(map[string]*metricFamily)}
}

// CounterHandle is a label-bound counter family handle.
type CounterHandle struct{ family *metricFamily }

// GaugeHandle is a label-bound gauge family handle.
type GaugeHandle struct{ family *metricFamily }

// HistogramHandle is a label-bound histogram family handle.
type HistogramHandle struct{ family *metricFamily }

func (r *Registry) family(name, help, kind string, buckets []float64, labelNames ...string) *metricFamily {
	if r == nil {
		return nil
	}
	if !validMetricName(name) {
		return nil
	}
	for _, l := range labelNames {
		if !validMetricName(l) {
			return nil
		}
	}
	sortedLabels := append([]string(nil), labelNames...)
	sort.Strings(sortedLabels)
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.families == nil {
		r.families = make(map[string]*metricFamily)
	}
	if existing, ok := r.families[name]; ok {
		return existing
	}
	f := &metricFamily{
		name:       name,
		help:       help,
		kind:       kind,
		labelNames: sortedLabels,
		buckets:    append([]float64(nil), buckets...),
		series:     make(map[string]*metricSeries),
	}
	sort.Float64s(f.buckets)
	r.families[name] = f
	r.familyList = append(r.familyList, name)
	return f
}

// Counter returns/creates a counter family.
func (r *Registry) Counter(name, help string, labelNames ...string) *CounterHandle {
	return &CounterHandle{family: r.family(name, help, "counter", nil, labelNames...)}
}

// Gauge returns/creates a gauge family.
func (r *Registry) Gauge(name, help string, labelNames ...string) *GaugeHandle {
	return &GaugeHandle{family: r.family(name, help, "gauge", nil, labelNames...)}
}

// Histogram returns/creates a histogram family with the supplied buckets
// (DefaultHistogramBuckets when nil/empty).
func (r *Registry) Histogram(name, help string, buckets []float64, labelNames ...string) *HistogramHandle {
	if len(buckets) == 0 {
		buckets = DefaultHistogramBuckets
	}
	return &HistogramHandle{family: r.family(name, help, "histogram", buckets, labelNames...)}
}

func (f *metricFamily) labelsKey(values map[string]string) (string, map[string]string) {
	safe := make(map[string]string, len(f.labelNames))
	var b strings.Builder
	for _, name := range f.labelNames {
		value := RedactMetricLabel(name, values[name])
		safe[name] = value
		b.WriteString(name)
		b.WriteString("=")
		b.WriteString(value)
		b.WriteString("\x00")
	}
	return b.String(), safe
}

func (f *metricFamily) seriesFor(values map[string]string, histogram bool) *metricSeries {
	if f == nil {
		return nil
	}
	key, safe := f.labelsKey(values)
	f.mu.Lock()
	defer f.mu.Unlock()
	if s, ok := f.series[key]; ok {
		return s
	}
	s := &metricSeries{labels: safe}
	if histogram {
		s.histogram = true
		s.buckets = make([]uint64, len(f.buckets)+1) // +Inf bucket at end
	}
	f.series[key] = s
	f.order = append(f.order, key)
	return s
}

// Inc adds 1 to a counter series.
func (h *CounterHandle) Inc(labels map[string]string) { h.Add(labels, 1) }

// Add adds delta (negative ignored) to a counter series.
func (h *CounterHandle) Add(labels map[string]string, delta float64) {
	if h == nil || h.family == nil || math.IsNaN(delta) || math.IsInf(delta, 0) || delta < 0 {
		return
	}
	s := h.family.seriesFor(labels, false)
	if s == nil {
		return
	}
	h.family.mu.Lock()
	s.value += delta
	h.family.mu.Unlock()
}

// Set sets a gauge series to value.
func (h *GaugeHandle) Set(labels map[string]string, value float64) {
	if h == nil || h.family == nil || math.IsNaN(value) || math.IsInf(value, 0) {
		return
	}
	s := h.family.seriesFor(labels, false)
	if s == nil {
		return
	}
	h.family.mu.Lock()
	s.value = value
	h.family.mu.Unlock()
}

// Add adjusts a gauge series by delta.
func (h *GaugeHandle) Add(labels map[string]string, delta float64) {
	if h == nil || h.family == nil || math.IsNaN(delta) || math.IsInf(delta, 0) {
		return
	}
	s := h.family.seriesFor(labels, false)
	if s == nil {
		return
	}
	h.family.mu.Lock()
	s.value += delta
	h.family.mu.Unlock()
}

// Observe records one histogram observation.
func (h *HistogramHandle) Observe(labels map[string]string, value float64) {
	if h == nil || h.family == nil || math.IsNaN(value) || math.IsInf(value, 0) {
		return
	}
	if value < 0 {
		value = 0
	}
	s := h.family.seriesFor(labels, true)
	if s == nil {
		return
	}
	h.family.mu.Lock()
	for i, bound := range h.family.buckets {
		if value <= bound {
			s.buckets[i]++
		}
	}
	s.buckets[len(h.family.buckets)]++ // +Inf
	s.sum += value
	s.count++
	h.family.mu.Unlock()
}

// Reset clears all metric series (tests/maintenance).
func (r *Registry) Reset() {
	if r == nil {
		return
	}
	r.mu.RLock()
	families := make([]*metricFamily, 0, len(r.families))
	for _, f := range r.families {
		families = append(families, f)
	}
	r.mu.RUnlock()
	for _, f := range families {
		f.mu.Lock()
		f.series = make(map[string]*metricSeries)
		f.order = nil
		f.mu.Unlock()
	}
}

// Snapshot returns a deterministic text snapshot (Prometheus exposition
// format) without trailing newline concerns.
func (r *Registry) RenderPrometheus() string {
	if r == nil {
		return ""
	}
	r.mu.RLock()
	names := append([]string(nil), r.familyList...)
	families := make(map[string]*metricFamily, len(names))
	for _, name := range names {
		families[name] = r.families[name]
	}
	r.mu.RUnlock()
	sort.Strings(names)
	var b strings.Builder
	for _, name := range names {
		f := families[name]
		if f == nil {
			continue
		}
		f.mu.RLock()
		if len(f.series) == 0 {
			f.mu.RUnlock()
			continue
		}
		b.WriteString("# HELP ")
		b.WriteString(f.name)
		b.WriteString(" ")
		b.WriteString(escapeHelp(f.help))
		b.WriteString("\n# TYPE ")
		b.WriteString(f.name)
		b.WriteString(" ")
		b.WriteString(f.kind)
		b.WriteString("\n")
		keys := append([]string(nil), f.order...)
		sort.Strings(keys)
		for _, key := range keys {
			s := f.series[key]
			if s == nil {
				continue
			}
			if f.kind == "histogram" {
				// Observe increments every bucket whose bound >= observation
				// plus the +Inf bucket, so stored buckets are already cumulative.
				for i, bound := range f.buckets {
					b.WriteString(f.name)
					b.WriteString("_bucket")
					b.WriteString(renderLabels(s.labels, map[string]string{"le": formatFloat(bound)}))
					b.WriteString(" ")
					b.WriteString(strconv.FormatUint(s.buckets[i], 10))
					b.WriteString("\n")
				}
				b.WriteString(f.name)
				b.WriteString("_bucket")
				b.WriteString(renderLabels(s.labels, map[string]string{"le": "+Inf"}))
				b.WriteString(" ")
				b.WriteString(strconv.FormatUint(s.buckets[len(f.buckets)], 10))
				b.WriteString("\n")
				b.WriteString(f.name)
				b.WriteString("_sum")
				b.WriteString(renderLabels(s.labels, nil))
				b.WriteString(" ")
				b.WriteString(formatFloat(s.sum))
				b.WriteString("\n")
				b.WriteString(f.name)
				b.WriteString("_count")
				b.WriteString(renderLabels(s.labels, nil))
				b.WriteString(" ")
				b.WriteString(strconv.FormatUint(s.count, 10))
				b.WriteString("\n")
				continue
			}
			b.WriteString(f.name)
			b.WriteString(renderLabels(s.labels, nil))
			b.WriteString(" ")
			b.WriteString(formatFloat(s.value))
			b.WriteString("\n")
		}
		f.mu.RUnlock()
	}
	return b.String()
}

// SnapshotValue returns the current value of a counter/gauge series for tests.
func (r *Registry) SnapshotValue(name string, labels map[string]string) (float64, bool) {
	if r == nil {
		return 0, false
	}
	r.mu.RLock()
	f := r.families[name]
	r.mu.RUnlock()
	if f == nil {
		return 0, false
	}
	key, _ := f.labelsKey(labels)
	f.mu.RLock()
	defer f.mu.RUnlock()
	s, ok := f.series[key]
	if !ok || s == nil {
		return 0, false
	}
	return s.value, true
}

// SnapshotHistogramCount returns count and sum for a histogram series (tests).
func (r *Registry) SnapshotHistogramCount(name string, labels map[string]string) (uint64, float64, bool) {
	if r == nil {
		return 0, 0, false
	}
	r.mu.RLock()
	f := r.families[name]
	r.mu.RUnlock()
	if f == nil {
		return 0, 0, false
	}
	key, _ := f.labelsKey(labels)
	f.mu.RLock()
	defer f.mu.RUnlock()
	s, ok := f.series[key]
	if !ok || s == nil {
		return 0, 0, false
	}
	return s.count, s.sum, true
}

func renderLabels(labels map[string]string, extra map[string]string) string {
	if len(labels) == 0 && len(extra) == 0 {
		return ""
	}
	names := make([]string, 0, len(labels)+len(extra))
	for k := range labels {
		names = append(names, k)
	}
	for k := range extra {
		names = append(names, k)
	}
	sort.Strings(names)
	var b strings.Builder
	b.WriteString("{")
	first := true
	for _, name := range names {
		value, ok := labels[name]
		if extra != nil {
			if v, ok2 := extra[name]; ok2 {
				value, ok = v, true
			}
		}
		if !ok {
			continue
		}
		if !first {
			b.WriteString(",")
		}
		first = false
		b.WriteString(name)
		b.WriteString(`="`)
		b.WriteString(escapeLabelValue(value))
		b.WriteString(`"`)
	}
	b.WriteString("}")
	return b.String()
}

func escapeLabelValue(v string) string {
	v = strings.ReplaceAll(v, `\`, `\\`)
	v = strings.ReplaceAll(v, "\n", `\n`)
	v = strings.ReplaceAll(v, `"`, `\"`)
	return v
}

func escapeHelp(v string) string {
	v = strings.ReplaceAll(v, `\`, `\\`)
	v = strings.ReplaceAll(v, "\n", `\n`)
	return v
}

func formatFloat(v float64) string {
	return strconv.FormatFloat(v, 'g', -1, 64)
}

func validMetricName(name string) bool {
	if name == "" {
		return false
	}
	for i, r := range name {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || r == '_' || (i > 0 && r >= '0' && r <= '9') {
			continue
		}
		return false
	}
	return true
}

// DefaultMetrics returns the process-wide metrics registry used by service and
// worker instrumentation when no request-scoped runtime is present.
func DefaultMetrics() *Registry {
	defaultRuntimeOnce.Do(initDefaultRuntime)
	return defaultRuntime.metrics
}

// ObserveDurationSeconds observes a duration in seconds on a histogram.
func ObserveDurationSeconds(h *HistogramHandle, labels map[string]string, start time.Time) {
	if h == nil || start.IsZero() {
		return
	}
	h.Observe(labels, time.Since(start).Seconds())
}

// FormatMetricError is a small helper for structured log messages.
func FormatMetricError(err error) string {
	if err == nil {
		return ""
	}
	return RedactString(err.Error())
}
