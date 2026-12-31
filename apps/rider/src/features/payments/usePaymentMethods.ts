import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFailureMessage, riderApi } from '../../services/api';
import {
  paymentMethodsFromResponse,
  type RiderPaymentMethodView,
} from './payments';

export interface PaymentMethodsResource {
  readonly methods: readonly RiderPaymentMethodView[];
  readonly loading: boolean;
  readonly error: string | undefined;
  readonly reload: () => void;
  readonly updateMethods: (
    updater: (current: readonly RiderPaymentMethodView[]) => readonly RiderPaymentMethodView[],
  ) => void;
}

/**
 * Loads GET /rider/payment-methods while `active` is true. Inactive clears the
 * list so a signed-out or menu-covered surface never keeps stale methods.
 */
export function usePaymentMethods(active: boolean): PaymentMethodsResource {
  const [methods, setMethods] = useState<readonly RiderPaymentMethodView[]>([]);
  // Start non-settled so the first active frame (or re-entry from Payments)
  // shows loading instead of transiently resolving Cash while methods refetch.
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [version, setVersion] = useState(0);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (!active) {
      requestIdRef.current += 1;
      setMethods([]);
      setLoading(true);
      setError(undefined);
      return;
    }
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    let alive = true;
    setLoading(true);
    setError(undefined);
    riderApi.paymentMethods()
      .then((response) => {
        if (!alive || requestId !== requestIdRef.current) return;
        setMethods(paymentMethodsFromResponse(response));
      })
      .catch((cause: unknown) => {
        if (!alive || requestId !== requestIdRef.current) return;
        setMethods([]);
        setError(apiFailureMessage(cause));
      })
      .finally(() => {
        if (alive && requestId === requestIdRef.current) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [active, version]);

  const reload = useCallback(() => {
    setVersion((current) => current + 1);
  }, []);

  const updateMethods = useCallback(
    (updater: (current: readonly RiderPaymentMethodView[]) => readonly RiderPaymentMethodView[]) => {
      setMethods((current) => updater(current));
    },
    [],
  );

  return { methods, loading: active ? loading : false, error, reload, updateMethods };
}
