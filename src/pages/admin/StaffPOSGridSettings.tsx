import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/use-toast';
import {
  loadStaffPOSGrid,
  POS_GRID_MAX_COLUMNS,
  POS_GRID_MAX_ROWS,
  saveStaffPOSGrid,
  type StaffPOSGrid,
} from '@/lib/staffPOSGrid';

export function StaffPOSGridSettings() {
  const { toast } = useToast();
  const [columns, setColumns] = useState('3');
  const [rows, setRows] = useState('4');
  const [configured, setConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    loadStaffPOSGrid()
      .then((grid) => {
        if (!active || !grid) return;
        setColumns(String(grid.columns));
        setRows(String(grid.rows));
        setConfigured(true);
      })
      .catch(() => { if (active) setLoadFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function save(grid: StaffPOSGrid | null) {
    setSaving(true);
    try {
      await saveStaffPOSGrid(grid);
      setConfigured(Boolean(grid));
      if (!grid) {
        setColumns('3');
        setRows('4');
      }
      toast({
        title: grid ? 'Staff POS layout saved' : 'Automatic layout restored',
        description: 'Staff registers pick up the layout when they reopen the POS.',
      });
    } catch {
      toast({ title: 'Could not save the staff POS layout', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  }

  const disabled = loading || loadFailed || saving;

  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>Staff POS Product Grid</CardTitle>
        <CardDescription>Set the number of products across each row and the number of rows per page in the Bottle Gallery and Full Catalog.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" data-confirm-action="Save POS grid settings" onSubmit={(event) => {
          event.preventDefault();
          void save({ columns: Number(columns), rows: Number(rows) });
        }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="pos-grid-columns">Products per row</Label>
              <Input id="pos-grid-columns" type="number" required min={1} max={POS_GRID_MAX_COLUMNS} value={columns} disabled={disabled} onChange={(event) => setColumns(event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pos-grid-rows">Rows per page</Label>
              <Input id="pos-grid-rows" type="number" required min={1} max={POS_GRID_MAX_ROWS} value={rows} disabled={disabled} onChange={(event) => setRows(event.target.value)} />
            </div>
          </div>
          {loading && <p role="status" className="text-sm text-muted-foreground">Loading the current layout…</p>}
          {loadFailed && <p role="alert" className="text-sm text-destructive">Could not load the layout. Reload Settings to try again.</p>}
          {!disabled && !configured && <p className="text-sm text-muted-foreground">Staff POS currently uses the automatic layout.</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={disabled}>{saving ? 'Saving…' : 'Save layout'}</Button>
            {configured && <Button type="button" variant="outline" disabled={disabled} data-confirm-action="Restore automatic layout" onClick={() => void save(null)}>Restore automatic layout</Button>}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
