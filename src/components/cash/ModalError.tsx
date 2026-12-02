import React from 'react';

/**
 * The page-level error banner sits behind a modal's dark backdrop, so a rejected save inside a modal looked like
 * "nothing happened". Every modal form renders this banner at its top so the server's Arabic message is visible.
 */
export function ModalError({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      data-testid="modal-error"
      className="p-3 bg-red-950/60 border border-red-800/60 rounded-lg text-red-300 text-xs"
    >
      {message}
    </div>
  );
}
