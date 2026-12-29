import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, SectionHeader, Sheet, TextField, useTheme } from '@poc/ui';
import { driverApi } from '../../api/client';
import { createAttemptGuard } from '../../core/attemptGuard';
import {
  DRIVER_VEHICLE_TYPE_LABELS,
  DRIVER_VEHICLE_TYPES,
  draftFromVehicle,
  emptyDriverVehicleDraft,
  isDriverVehicleDraftValid,
  validateDriverVehicleDraft,
  vehicleFromApi,
  type DriverVehicle,
  type DriverVehicleDraft,
  type DriverVehicleDraftField,
  type DriverVehicleType,
} from '../../core/vehicle';
import { loadDriverVehicle, saveDriverVehicle } from './vehicleFlow';

export interface VehicleScreenViewProps {
  readonly vehicle: DriverVehicle | null;
  readonly draft: DriverVehicleDraft;
  readonly loading: boolean;
  readonly loaded: boolean;
  readonly saving: boolean;
  readonly saved: boolean;
  readonly error?: string;
  readonly staleConflict: boolean;
  readonly onChange: (field: DriverVehicleDraftField, value: string) => void;
  readonly onSelectType: (type: DriverVehicleType) => void;
  readonly onSave: () => void;
  readonly onRetry: () => void;
}

export function VehicleScreenView({
  vehicle,
  draft,
  loading,
  loaded,
  saving,
  saved,
  error,
  staleConflict,
  onChange,
  onSelectType,
  onSave,
  onRetry,
}: VehicleScreenViewProps) {
  const theme = useTheme();
  const errors = validateDriverVehicleDraft(draft);
  const valid = isDriverVehicleDraftValid(draft);

  return (
    <SafeAreaView testID="driver-vehicle" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: theme.space[3], padding: theme.space[3] }}
        keyboardShouldPersistTaps="handled"
      >
        <SectionHeader title="Vehicle" eyebrow="DRIVER VEHICLE" density="comfortable" />

        {loading && !loaded ? (
          <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>Loading…</Text>
        ) : null}

        {loaded ? (
          <Sheet
            title={vehicle === null ? 'Set up your vehicle' : 'Vehicle details'}
            density="comfortable"
          >
            <View style={{ gap: theme.space[3] }}>
              {vehicle === null ? (
                <Text
                  testID="driver-vehicle-empty"
                  style={{ color: theme.color.muted, fontSize: theme.font.base }}
                >
                  No vehicle saved yet. Enter your vehicle details to get started.
                </Text>
              ) : null}
              <TextField
                label="Make"
                testID="driver-vehicle-make"
                value={draft.make}
                onChangeText={(value) => onChange('make', value)}
                placeholder="e.g. Toyota"
                helperText={errors.make}
                variant={errors.make ? 'error' : 'default'}
                autoCapitalize="words"
                autoCorrect={false}
                density="comfortable"
              />
              <TextField
                label="Model"
                testID="driver-vehicle-model"
                value={draft.model}
                onChangeText={(value) => onChange('model', value)}
                placeholder="e.g. Camry"
                helperText={errors.model}
                variant={errors.model ? 'error' : 'default'}
                autoCapitalize="words"
                autoCorrect={false}
                density="comfortable"
              />
              <TextField
                label="Color"
                testID="driver-vehicle-color"
                value={draft.color}
                onChangeText={(value) => onChange('color', value)}
                placeholder="e.g. White"
                helperText={errors.color}
                variant={errors.color ? 'error' : 'default'}
                autoCapitalize="words"
                autoCorrect={false}
                density="comfortable"
              />
              <TextField
                label="Year"
                testID="driver-vehicle-year"
                value={draft.year}
                onChangeText={(value) => onChange('year', value)}
                placeholder="e.g. 2020"
                helperText={errors.year}
                variant={errors.year ? 'error' : 'default'}
                keyboardType="numeric"
                autoCapitalize="none"
                autoCorrect={false}
                density="comfortable"
              />
              <TextField
                label="Plate number"
                testID="driver-vehicle-plate"
                value={draft.plateNumber}
                onChangeText={(value) => onChange('plateNumber', value)}
                placeholder="e.g. ABC123"
                helperText={errors.plateNumber}
                variant={errors.plateNumber ? 'error' : 'default'}
                autoCapitalize="characters"
                autoCorrect={false}
                density="comfortable"
              />

              <View style={{ gap: theme.space[2] }}>
                <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>
                  Vehicle type
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
                  {DRIVER_VEHICLE_TYPES.map((type) => {
                    const active = draft.vehicleType === type;
                    const label = DRIVER_VEHICLE_TYPE_LABELS[type];
                    return (
                      <Pressable
                        key={type}
                        testID={`driver-vehicle-type-${type}`}
                        accessibilityRole="button"
                        accessibilityLabel={label}
                        accessibilityState={{ selected: active }}
                        aria-selected={active}
                        onPress={() => onSelectType(type)}
                        style={{
                          minHeight: theme.size.touchMin,
                          minWidth: theme.size.touchMin,
                          alignItems: 'center',
                          justifyContent: 'center',
                          paddingHorizontal: theme.space[3],
                          paddingVertical: theme.space[2],
                          borderRadius: theme.radius.md,
                          borderWidth: theme.border.width,
                          borderColor: active ? theme.color.action : theme.color.line,
                          backgroundColor: active ? theme.color.action : theme.color.surface,
                        }}
                      >
                        <Text
                          style={{
                            color: active ? theme.color.actionInk : theme.color.fg,
                            fontSize: theme.font.base,
                          }}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                {errors.vehicleType ? (
                  <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>
                    {errors.vehicleType}
                  </Text>
                ) : null}
              </View>

              <Button
                testID="driver-vehicle-save"
                label={saving ? 'Saving…' : 'Save vehicle'}
                icon="check"
                fullWidth
                density="comfortable"
                disabled={saving || !valid}
                onPress={onSave}
              />
              {saved ? (
                <Text
                  testID="driver-vehicle-saved"
                  accessibilityLiveRegion="polite"
                  style={{ color: theme.color.fg, fontSize: theme.font.base }}
                >
                  Vehicle saved
                </Text>
              ) : null}
            </View>
          </Sheet>
        ) : null}

        {error ? (
          <ErrorRow
            testID="driver-vehicle-error"
            message={error}
            onRetry={onRetry}
            retryLabel={staleConflict ? 'Refresh' : 'Retry'}
            variant="banner"
            density="comfortable"
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

export function VehicleScreen() {
  const [vehicle, setVehicle] = useState<DriverVehicle | null>(null);
  const [draft, setDraft] = useState<DriverVehicleDraft>(emptyDriverVehicleDraft);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [staleConflict, setStaleConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const vehicleRef = useRef<DriverVehicle | null>(null);
  const editGenerationRef = useRef(0);
  const saveGuardRef = useRef(createAttemptGuard());

  const loadVehicle = useCallback(async (options: {
    readonly keepDraft?: boolean;
    readonly clearSaveError?: boolean;
  } = {}): Promise<void> => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setLoadError(undefined);
    try {
      const outcome = await loadDriverVehicle({
        getDriverVehicle: () => driverApi.getDriverVehicle(),
        isCurrent: () => mountedRef.current && requestId === requestRef.current,
      });
      if (outcome.kind === 'ignored') return;
      if (outcome.kind === 'loaded') {
        const nextVehicle = vehicleFromApi(outcome.response);
        vehicleRef.current = nextVehicle;
        setVehicle(nextVehicle);
        setLoaded(true);
        if (options.keepDraft !== true) {
          setDraft(draftFromVehicle(nextVehicle));
        }
        if (options.clearSaveError) {
          setSaveError(undefined);
          setStaleConflict(false);
        }
      } else {
        setLoadError(outcome.message);
      }
    } finally {
      if (mountedRef.current && requestId === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadVehicle();
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, [loadVehicle]);

  const updateDraft = (next: Partial<DriverVehicleDraft>): void => {
    editGenerationRef.current += 1;
    setDraft((current) => ({ ...current, ...next }));
    setSaved(false);
    if (!staleConflict) setSaveError(undefined);
  };

  const changeField = (field: DriverVehicleDraftField, value: string): void => {
    updateDraft({ [field]: value });
  };

  const selectType = (type: DriverVehicleType): void => {
    updateDraft({ vehicleType: type });
  };

  const saveVehicle = async (): Promise<void> => {
    if (!saveGuardRef.current.begin()) return;
    if (!isDriverVehicleDraftValid(draft)) {
      saveGuardRef.current.end();
      return;
    }
    const requestId = ++requestRef.current;
    const editGeneration = editGenerationRef.current;
    setSaving(true);
    setSaveError(undefined);
    setStaleConflict(false);
    setSaved(false);
    try {
      const outcome = await saveDriverVehicle({
        updateDriverVehicle: (body) => driverApi.updateDriverVehicle(body),
        isCurrent: () => mountedRef.current && requestId === requestRef.current,
      }, {
        draft,
        expectedVersion: vehicleRef.current?.version,
      });
      if (outcome.kind === 'ignored') return;
      if (outcome.kind === 'saved') {
        const savedVehicle = vehicleFromApi(outcome.response);
        if (!savedVehicle) {
          setSaveError('Vehicle details could not be read');
          return;
        }
        const editedDuringSave = editGenerationRef.current !== editGeneration;
        vehicleRef.current = savedVehicle;
        setVehicle(savedVehicle);
        setLoaded(true);
        if (!editedDuringSave) setDraft(draftFromVehicle(savedVehicle));
        setSaveError(undefined);
        setStaleConflict(false);
        setSaved(true);
      } else if (outcome.kind === 'stale') {
        // Keep the draft visible; show the server message verbatim and only an
        // explicit Refresh re-reads the vehicle/version.
        setSaveError(outcome.message);
        setStaleConflict(true);
      } else {
        setSaveError(outcome.message);
      }
    } finally {
      saveGuardRef.current.end();
      if (mountedRef.current) setSaving(false);
    }
  };

  const error = loadError ?? saveError;
  const retry = (): void => {
    if (staleConflict) {
      void loadVehicle({ keepDraft: true, clearSaveError: true });
      return;
    }
    if (loadError) {
      void loadVehicle();
      return;
    }
    void saveVehicle();
  };

  return (
    <VehicleScreenView
      vehicle={vehicle}
      draft={draft}
      loading={loading}
      loaded={loaded}
      saving={saving}
      saved={saved}
      error={error}
      staleConflict={staleConflict}
      onChange={changeField}
      onSelectType={selectType}
      onSave={() => void saveVehicle()}
      onRetry={retry}
    />
  );
}
