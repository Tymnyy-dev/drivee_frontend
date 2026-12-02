import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig(({ mode }) => ({
  define: mode === 'voice-native' || mode === 'voice-adaptive' ? {
    'import.meta.env.VITE_VOSK_ADAPTIVE_ENDPOINT': JSON.stringify(mode === 'voice-adaptive' ? '1' : '0'),
    'import.meta.env.VITE_VOSK_PAUSE_MS': JSON.stringify('0'),
    'import.meta.env.VITE_PIPER_THREADS': JSON.stringify('4'),
  } : undefined,
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
    headers: isolationHeaders,
  },
  preview: { headers: isolationHeaders },
}));
