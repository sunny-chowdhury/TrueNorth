import { type ReactNode, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { Link } from 'react-router-dom';

export function PortalBrand({ to }: { to: string }) {
  return <Link className="portal-brand" to={to} aria-label="True North portal">
    <span className="portal-compass" aria-hidden="true" /> True North
  </Link>;
}

export function PortalDialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog className="portal-dialog" ref={dialog} onClose={onClose} aria-labelledby="portal-dialog-title">
    <div className="portal-dialog-header">
      <h2 id="portal-dialog-title">{title}</h2>
      <button className="portal-icon-button" type="button" aria-label="Close dialog" onClick={() => dialog.current?.close()}><X size={20} /></button>
    </div>
    <div className="portal-dialog-body">{children}</div>
  </dialog>;
}
