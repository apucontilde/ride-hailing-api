package features

// ClearOverride removes an in-memory region override. Database-backed Flags
// caches are refreshed through Invalidate; in-memory instances (tests/db-less
// harnesses) use this method so an admin feature-flag DELETE immediately falls
// back to the deployment default. Clearing an absent region is a no-op.
func (f *Flags) ClearOverride(feature, regionID string) {
	if f == nil || regionID == "" {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if regions, ok := f.overrides[feature]; ok {
		delete(regions, regionID)
		if len(regions) == 0 {
			delete(f.overrides, feature)
		}
	}
}
