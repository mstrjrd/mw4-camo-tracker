import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Download, ImageOff, Loader2, RefreshCw, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import SeasonBadge from '../components/SeasonBadge';
import { fromRow, toRow, useCatalog } from '../catalog';
import { BUCKET, dbErrorMessage } from './WeaponEditor';
import { prepareImage, scanCodmunity } from './codmunity';

// Challenges codmunity gives per mode (3 special camos + Or, Platine, Rupture harmonique)
const IMPORTED_PER_MODE = 6;

async function uploadImage(id, url) {
  const blob = await prepareImage(url);
  const ext = blob.type === 'image/webp' ? 'webp' : 'png';
  const path = `${id}-${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: blob.type });
  if (error) throw error;
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

const errorText = e =>
  /row-level security/i.test(e?.message || '')
    ? "Envoi refusé par le stockage : exécute supabase/admin.sql en entier."
    : dbErrorMessage(e);

const countFilled = w => ['multi', 'dmz', 'warzone']
  .map(m => w[m].slice(0, IMPORTED_PER_MODE).filter(s => s.trim()).length)
  .reduce((a, b) => a + b, 0);

function Row({ checked, onCheckedChange, disabled, image, title, status, children }) {
  return (
    <label className={cn('flex items-center gap-3 px-3 py-2.5', !disabled && 'cursor-pointer')}>
      <Checkbox checked={checked} onCheckedChange={v => onCheckedChange(!!v)} disabled={disabled} />
      <div className="weapon-img flex h-12 w-24 shrink-0 items-center justify-center">
        {image
          ? <img src={image} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />
          : <ImageOff className="size-4 text-muted-foreground" />}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium uppercase">{title}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">{children}</div>
      </div>
      <span className="w-5 shrink-0">
        {status === 'busy' && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
        {status === 'done' && <Check className="size-4 text-emerald-400" />}
        {status === 'error' && <X className="size-4 text-destructive" />}
      </span>
    </label>
  );
}

/** Side panel: finds the weapons codmunity.gg has and the catalog doesn't, and adds them with their image. */
export default function CodmunityImport({ open, onOpenChange }) {
  const catalog = useCatalog();
  // scanning | ready | error
  const [phase, setPhase] = useState('scanning');
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [status, setStatus] = useState({});
  const [busy, setBusy] = useState(false);

  const scan = async () => {
    setPhase('scanning');
    setStatus({});
    try {
      // Read the table itself rather than the context, which may still hold the bundled catalog:
      // a weapon already in the base must never be proposed again.
      const { data, error: dbError } = await supabase.from('weapons').select('*');
      if (dbError) throw Object.assign(new Error(dbErrorMessage(dbError)), { db: true });
      const r = await scanCodmunity(data.map(fromRow));
      setResult(r);
      setSelected(new Set([...r.weapons.map(w => 'new:' + w.id), ...r.images.map(i => 'img:' + i.weapon.id)]));
      setPhase('ready');
    } catch (e) {
      console.error(e);
      setError(e.db ? e.message : 'Impossible de joindre codmunity.gg. Réessaie dans quelques minutes.');
      setPhase('error');
    }
  };

  useEffect(() => { if (open) scan(); }, [open]);

  const toggle = (key, on) => setSelected(s => {
    const next = new Set(s);
    if (on) next.add(key); else next.delete(key);
    return next;
  });

  const run = async () => {
    setBusy(true);
    let ok = 0, failed = 0;
    const mark = (key, v) => setStatus(s => ({ ...s, [key]: v }));

    for (const w of result.weapons) {
      const key = 'new:' + w.id;
      if (!selected.has(key) || status[key] === 'done') continue;
      mark(key, 'busy');
      try {
        // A missing image doesn't block the weapon: it can be added later in the editor
        let image = null;
        if (w.icon) {
          try { image = await uploadImage(w.id, w.icon); } catch (e) { toast.error(`${w.name} : image non récupérée (${errorText(e)})`); }
        }
        const { error } = await supabase.from('weapons').insert(toRow({ ...w, image }));
        if (error) throw error;
        mark(key, 'done');
        ok++;
      } catch (e) {
        mark(key, 'error');
        failed++;
        toast.error(`${w.name} : ${errorText(e)}`);
      }
    }

    for (const { weapon, icon } of result.images) {
      const key = 'img:' + weapon.id;
      if (!selected.has(key) || status[key] === 'done') continue;
      mark(key, 'busy');
      try {
        const image_url = await uploadImage(weapon.id, icon);
        const { error } = await supabase.from('weapons')
          .update({ image_url, updated_at: new Date().toISOString() }).eq('id', weapon.id);
        if (error) throw error;
        mark(key, 'done');
        ok++;
      } catch (e) {
        mark(key, 'error');
        failed++;
        toast.error(`${weapon.name} : ${errorText(e)}`);
      }
    }

    setBusy(false);
    if (ok) {
      await catalog.reload();
      toast.success(`${ok} élément(s) importé(s) depuis codmunity`);
    }
    if (ok && !failed) onOpenChange(false);
  };

  const pending = result
    ? [...selected].filter(k => status[k] !== 'done').length
    : 0;
  const empty = result && !result.weapons.length && !result.images.length;

  return (
    <Sheet open={open} onOpenChange={v => !busy && onOpenChange(v)}>
      <SheetContent className="w-full gap-0 p-0 data-[side=right]:sm:max-w-2xl">
        <SheetHeader className="border-b">
          <SheetTitle>Importer depuis codmunity</SheetTitle>
          <SheetDescription>
            Compare le catalogue avec codmunity.gg et ajoute les armes manquantes avec leur image et leurs défis traduits.
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
          {phase === 'scanning' && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />Recherche des nouveautés sur codmunity…
            </p>
          )}

          {phase === 'error' && (
            <div className="space-y-3">
              <p className="flex items-center gap-2 text-sm">
                <AlertTriangle className="size-4 shrink-0 text-amber-400" />
                {error}
              </p>
              <Button variant="outline" size="sm" onClick={scan}><RefreshCw />Réessayer</Button>
            </div>
          )}

          {phase === 'ready' && (<>
            {!result.translated && (
              <p className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-400" />
                Traductions françaises indisponibles : les défis seront laissés vides, à remplir dans l'éditeur.
              </p>
            )}

            {empty && <p className="text-sm text-muted-foreground">Le catalogue est à jour : aucune nouvelle arme ni image manquante.</p>}

            {result.weapons.length > 0 && (
              <section className="space-y-3">
                <h3 className="text-sm font-medium">Nouvelles armes <span className="text-muted-foreground tabular-nums">({result.weapons.length})</span></h3>
                <div className="divide-y overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
                  {result.weapons.map(w => {
                    const key = 'new:' + w.id;
                    const n = countFilled(w);
                    return (
                      <Row key={key} checked={selected.has(key)} onCheckedChange={v => toggle(key, v)}
                        disabled={busy || status[key] === 'done'} image={w.icon} title={w.name} status={status[key]}>
                        {w.category}
                        <span aria-hidden>·</span>
                        <SeasonBadge season={w.season} />
                        <span aria-hidden>·</span>
                        <span className={cn('tabular-nums', n < IMPORTED_PER_MODE * 3 && 'text-amber-400')}>
                          {n}/{IMPORTED_PER_MODE * 3} défis
                        </span>
                        {!w.icon && <><span aria-hidden>·</span>sans image</>}
                      </Row>
                    );
                  })}
                </div>
                <p className="text-xs text-muted-foreground">
                  La saison est déduite de codmunity (sinon la dernière saison du catalogue). Vérifie chaque arme dans l'éditeur après l'import.
                </p>
              </section>
            )}

            {result.images.length > 0 && (
              <section className="space-y-3">
                <h3 className="text-sm font-medium">Images manquantes <span className="text-muted-foreground tabular-nums">({result.images.length})</span></h3>
                <div className="divide-y overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
                  {result.images.map(({ weapon, icon }) => {
                    const key = 'img:' + weapon.id;
                    return (
                      <Row key={key} checked={selected.has(key)} onCheckedChange={v => toggle(key, v)}
                        disabled={busy || status[key] === 'done'} image={icon} title={weapon.name} status={status[key]}>
                        {weapon.category}
                        <span aria-hidden>·</span>
                        Arme déjà au catalogue, sans image
                      </Row>
                    );
                  })}
                </div>
              </section>
            )}
          </>)}
        </div>

        <SheetFooter className="flex-row justify-end border-t">
          <Button type="button" variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>Fermer</Button>
          {phase === 'ready' && !empty && (
            <Button type="button" disabled={busy || !pending} onClick={run}>
              {busy ? <Loader2 className="animate-spin" /> : <Download />}Importer ({pending})
            </Button>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
