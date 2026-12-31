import { type ReactNode, useState } from 'react';

/** A file picker that also takes dropped files. */
export function Drop({ accept, multiple, onFiles, children }: { accept: string; multiple?: boolean; onFiles: (f: File[]) => void; children: ReactNode }) {
  const [over, setOver] = useState(false);
  return (
    <label
      className={over ? 'drop over' : 'drop'}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFiles([...e.dataTransfer.files]); }}
    >
      <input type="file" accept={accept} multiple={multiple} onChange={(e) => { onFiles([...e.target.files ?? []]); e.target.value = ''; }} />
      {children}
    </label>
  );
}
