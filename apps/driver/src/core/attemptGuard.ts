/** Synchronous single-flight guard for explicit user writes (double-submit protection). */
export interface AttemptGuard {
  begin(): boolean;
  end(): void;
}

export function createAttemptGuard(): AttemptGuard {
  let active = false;
  return {
    begin(): boolean {
      if (active) return false;
      active = true;
      return true;
    },
    end(): void {
      active = false;
    },
  };
}
