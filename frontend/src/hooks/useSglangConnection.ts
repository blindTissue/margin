import { useCallback, useEffect, useState } from 'react';
import { MOCK_MODEL_NAME } from '../core/mockEngine';
import { fetchAvailableModels } from '../core/sse';

export type ConnectionStatus = 'checking' | 'connected' | 'offline' | 'mock';

export interface SglangConnectionState {
  status: ConnectionStatus;
  models: string[];
  activeModel: string;
  error: string | null;
  refresh: () => Promise<void>;
}

export function useSglangConnection(options: {
  upstreamBaseUrl: string;
  modelOverride: string;
  apiKey?: string;
  mockMode: boolean;
}): SglangConnectionState {
  const { upstreamBaseUrl, modelOverride, apiKey, mockMode } = options;
  const [status, setStatus] = useState<ConnectionStatus>(mockMode ? 'mock' : 'checking');
  const [models, setModels] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (mockMode) {
      setStatus('mock');
      setModels([MOCK_MODEL_NAME]);
      setError(null);
      return;
    }

    setStatus('checking');
    setError(null);
    try {
      const discovered = await fetchAvailableModels(upstreamBaseUrl, apiKey);
      setModels(discovered);
      setStatus('connected');
    } catch (err) {
      setModels([]);
      setStatus('offline');
      setError((err as Error).message);
    }
  }, [apiKey, mockMode, upstreamBaseUrl]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const activeModel = mockMode
    ? MOCK_MODEL_NAME
    : modelOverride.trim() || models[0] || 'Qwen4-35B-A3B';

  return {
    status,
    models,
    activeModel,
    error,
    refresh,
  };
}
