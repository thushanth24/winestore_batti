import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/components/ui/use-toast";
import { Lock, ShieldCheck, ShieldAlert } from "lucide-react";

import { StaffPOSGridSettings } from "./StaffPOSGridSettings";

export default function SettingsPage() {
  const { toast } = useToast();

  const [pinIsSet, setPinIsSet] = useState<boolean | null>(null);
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [saving, setSaving] = useState(false);

  const loadStatus = async () => {
    const { data, error } = await supabase.rpc("manager_lock_pin_is_set");
    if (error) {
      toast({ title: "Error", description: "Could not load PIN status.", variant: "destructive" });
      return;
    }
    setPinIsSet(Boolean(data));
  };

  useEffect(() => {
    loadStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();

    if (!/^[0-9]{4,8}$/.test(pin)) {
      toast({ title: "Invalid PIN", description: "Enter 4 to 8 digits.", variant: "destructive" });
      return;
    }
    if (pin !== confirmPin) {
      toast({ title: "PINs do not match", description: "Re-enter the same PIN in both fields.", variant: "destructive" });
      return;
    }

    setSaving(true);
    try {
      const { error } = await supabase.rpc("set_manager_lock_pin", { p_pin: pin });
      if (error) throw error;
      toast({ title: "PIN saved", description: "Managers must now enter this PIN to open the Products and Report tabs." });
      setPin("");
      setConfirmPin("");
      loadStatus();
    } catch (error: any) {
      toast({ title: "Could not save PIN", description: error.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Tabs defaultValue="pos" className="w-full space-y-3">
      <div className="flex items-center gap-3">
        <div className="p-2 rounded-xl bg-gradient-to-br from-slate-700 to-slate-900 shadow-lg">
          <Lock className="h-5 w-5 text-white" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Settings</h1>
          <p className="text-sm text-slate-500">Manage security and staff POS settings.</p>
        </div>
      </div>

      <TabsList className="h-auto max-w-full flex-wrap justify-start">
        <TabsTrigger value="pos">Staff POS</TabsTrigger>
        <TabsTrigger value="security">Manager PIN</TabsTrigger>
      </TabsList>
      <TabsContent value="pos"><StaffPOSGridSettings /></TabsContent>

      <TabsContent value="security">

      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Lock className="h-5 w-5 text-slate-700" />
            Manager Lock PIN
          </CardTitle>
          <CardDescription>
            Managers must enter this PIN to open the <strong>Products</strong> and <strong>Report</strong> tabs in the
            Manager Console. Only admins can set or change it.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div
            className={`flex items-center gap-2 rounded-lg border px-4 py-3 text-sm font-medium ${
              pinIsSet
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-amber-200 bg-amber-50 text-amber-800"
            }`}
          >
            {pinIsSet ? <ShieldCheck className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
            {pinIsSet === null
              ? "Checking current status…"
              : pinIsSet
              ? "A PIN is currently set. The tabs are locked."
              : "No PIN set yet. The tabs are currently open until you set one."}
          </div>

          <form className="space-y-4" onSubmit={handleSave}>
            <div className="space-y-2">
              <Label htmlFor="pin">{pinIsSet ? "New PIN" : "PIN"} (4–8 digits)</Label>
              <Input
                id="pin"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={8}
                value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))}
                placeholder="••••"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm-pin">Confirm PIN</Label>
              <Input
                id="confirm-pin"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={8}
                value={confirmPin}
                onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, ""))}
                placeholder="••••"
              />
            </div>
            <Button type="submit" disabled={saving || !pin || !confirmPin}>
              {saving ? "Saving…" : pinIsSet ? "Update PIN" : "Set PIN"}
            </Button>
          </form>
        </CardContent>
      </Card>
      </TabsContent>
    </Tabs>
  );
}
