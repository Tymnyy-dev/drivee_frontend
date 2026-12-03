import { useRef, useState, type DragEvent } from 'react';
import { FolderOpen, Play, Upload } from 'lucide-react';

interface CsvLoaderViewProps {
  isLoading: boolean;
  error: string | null;
  onLoadFiles: (files: FileList | File[]) => Promise<void>;
  onLoadSample: () => Promise<void>;
}

export function CsvLoaderView({
  isLoading,
  error,
  onLoadFiles,
  onLoadSample,
}: CsvLoaderViewProps) {
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length > 0) {
      void onLoadFiles(e.dataTransfer.files);
    }
  };

  return (
    <div className="loader-screen">
      <div className="loader-card">
        <div className="brand-group">
          <span className="brand-badge">Drivee</span>
          <h1 style={{ margin: 0, fontSize: 20 }}>Симулятор смены водителя</h1>
        </div>

        <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 14, lineHeight: 1.5 }}>
          Загрузите нарезанную смену в формате кейса (поддерживается как полный формат, так и
          финальный урезанный без <code>reaction_ts</code>, <code>status</code>,{' '}
          <code>final_price</code> и <code>cancel_ts</code>).
        </p>

        <div
          className={`dropzone ${dragging ? 'dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
        >
          <Upload size={32} style={{ color: 'var(--accent)', marginBottom: 8 }} />
          <div style={{ fontWeight: 700, marginBottom: 6 }}>
            Перетащите CSV-файлы смены сюда
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 14 }}>
            Выберите <code>feed_snapshots.csv</code>, <code>smart_notifications.csv</code>,{' '}
            <code>orders.csv</code> и <code>zone_distances.csv</code> для финальной смены
            или <code>shifts.csv</code> для прежнего формата.
          </div>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={isLoading}
              onClick={() => fileInputRef.current?.click()}
            >
              <FolderOpen size={16} />
              Выбрать файлы CSV
            </button>
            <button
              type="button"
              className="btn"
              disabled={isLoading}
              onClick={() => void onLoadSample()}
            >
              <Play size={16} />
              Открыть демо-смену
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void onLoadFiles(e.target.files);
              }
            }}
          />
        </div>

        {error && <div className="error-box">{error}</div>}
      </div>
    </div>
  );
}
