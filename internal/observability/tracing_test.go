package observability

import (
	"context"
	"strings"
	"testing"
)

func TestTraceParentParseFormatAndInvalidRejection(t *testing.T) {
	tp := "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
	tc, ok := ParseTraceParent(tp)
	if !ok {
		t.Fatal("valid traceparent rejected")
	}
	if tc.TraceID != "4bf92f3577b34da6a3ce929d0e0e4736" || tc.SpanID != "00f067aa0ba902b7" || !tc.Sampled {
		t.Fatalf("parsed = %+v", tc)
	}
	if got := tc.TraceParent(); got != tp {
		t.Fatalf("TraceParent round-trip = %q, want %q", got, tp)
	}
	bad := []string{
		"",
		"garbage",
		"00-00000000000000000000000000000000-00f067aa0ba902b7-01",
		"00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01",
		"ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
		"00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-zz",
		"00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01-extra",
	}
	for _, header := range bad {
		if _, ok := ParseTraceParent(header); ok {
			t.Errorf("invalid traceparent %q accepted", header)
		}
	}
}

type recordingSpanObserver struct {
	spans []SpanData
}

func (r *recordingSpanObserver) ObserveSpan(data SpanData) {
	r.spans = append(r.spans, data)
}

func TestTracerParentPropagationSamplingAndRedaction(t *testing.T) {
	observer := &recordingSpanObserver{}
	tracer := NewTracer("test-service", 1.0)
	tracer.SetObserver(observer)

	parentTP := "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
	ctx := ContextWithTraceParent(context.Background(), parentTP)
	ctx, span := tracer.StartSpan(ctx, "HTTP POST", SpanKindServer,
		Attr("http.method", "POST"),
		Attr("authorization", "Bearer secret-token"),
		Attr("error.detail", "card 4111111111111111 cvv 123"),
	)
	ctx2, child := tracer.StartSpan(ctx, "payment.charge", SpanKindClient, Attr("amount", 100))
	child.End(nil)
	span.End(nil)

	if len(observer.spans) != 2 {
		t.Fatalf("observed %d spans, want 2", len(observer.spans))
	}
	var parentSpan, childSpan SpanData
	for _, sp := range observer.spans {
		if sp.Name == "HTTP POST" {
			parentSpan = sp
		} else {
			childSpan = sp
		}
	}
	if parentSpan.TraceID != "4bf92f3577b34da6a3ce929d0e0e4736" {
		t.Errorf("trace id not propagated from traceparent: %+v", parentSpan)
	}
	if parentSpan.ParentSpanID != "00f067aa0ba902b7" {
		t.Errorf("parent span id = %q", parentSpan.ParentSpanID)
	}
	if childSpan.ParentSpanID != parentSpan.SpanID || childSpan.TraceID != parentSpan.TraceID {
		t.Errorf("child span not linked to parent: parent=%+v child=%+v", parentSpan, childSpan)
	}
	if !childSpan.Sampled || childSpan.Kind != SpanKindClient {
		t.Errorf("child span sampled/kind = %v/%v", childSpan.Sampled, childSpan.Kind)
	}
	for k, v := range parentSpan.Attributes {
		if strings.Contains(strings.ToLower(k), "authorization") && v == "Bearer secret-token" {
			t.Errorf("sensitive span attribute leaked: %s=%v", k, v)
		}
		if s, ok := v.(string); ok && (strings.Contains(s, "4111111111111111") || strings.Contains(s, "123")) {
			t.Errorf("span attribute leaked card data: %s=%q", k, s)
		}
	}
	if tc, ok := TraceContextFromContext(ctx2); !ok || tc.TraceID != parentSpan.TraceID || tc.SpanID != childSpan.SpanID {
		t.Errorf("context trace propagation = %+v ok=%v", tc, ok)
	}
}

func TestTracerRespectsParentSampledFlagAndRatioZero(t *testing.T) {
	observer := &recordingSpanObserver{}
	tracer := NewTracer("test", 0)
	tracer.SetObserver(observer)
	// Root with ratio 0 is unsampled.
	_, root := tracer.StartSpan(context.Background(), "root", SpanKindInternal)
	root.End(nil)
	if len(observer.spans) != 0 {
		t.Fatalf("ratio 0 root observed %d spans", len(observer.spans))
	}
	if root.TraceID() == "" {
		t.Fatal("unsampled root must still carry a trace id for log correlation")
	}
	// Parent-based sampling honors an upstream sampled=0 decision.
	unsampledParent := ContextWithTraceParent(context.Background(), "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00")
	_, child := tracer.StartSpan(unsampledParent, "child", SpanKindInternal)
	child.End(nil)
	if len(observer.spans) != 0 {
		t.Fatalf("unsampled parent produced observed spans")
	}
	// Parent-based sampling honors an upstream sampled=1 decision even at 0 ratio.
	sampledParent := ContextWithTraceParent(context.Background(), "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")
	_, sampledChild := tracer.StartSpan(sampledParent, "sampled-child", SpanKindInternal)
	sampledChild.End(nil)
	if len(observer.spans) != 1 || !observer.spans[0].Sampled {
		t.Fatalf("sampled parent decision not honored: %+v", observer.spans)
	}
}
