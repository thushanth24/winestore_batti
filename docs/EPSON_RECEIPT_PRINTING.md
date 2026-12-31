# Epson TM-T82 receipt printing

WineStore release 14 prints sale receipts, old invoices, and coinage through the Epson TM-T82 Windows driver. The register launcher opens Edge or Chrome with silent printing enabled. [Chromium print switches](https://chromium.googlesource.com/chromium/src/+/HEAD/chrome/common/chrome_switches.h)

1. In Windows **Printers & scanners**, turn off **Let Windows manage my default printer** and set the **Epson TM-T82** as the default. In the Epson driver's printing preferences, select the 80 mm roll used by the POS layout. [Microsoft default-printer setup](https://support.microsoft.com/en-us/windows/hardware/printer/set-a-default-printer-in-windows) · [Epson TM-T82 support](https://www.epson.co.in/Support/Printers/Point-of-Sale/Receipt-Printers/Epson-TM-T82/s/SPT_C31CB10302)
2. Extract the silent-print launcher ZIP on the register. If Windows shows **Unblock** in the ZIP's **Properties**, select it before extracting. Double-click **Start Epson Printing.cmd**, then paste the shop's POS address. The launcher opens a dedicated register window. Sign in there on first use.
3. Use **Print** from that window. For an old bill, open **OLDINV**, select the invoice, then click **Print invoice**. Print a coinage receipt first to verify the output and paper cut. Ordinary browser tabs use their configured print settings.

### Starting from the repository

Run the launcher from the repository root with the shop's POS address.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\start-receipt-pos.ps1 -PosUrl 'https://your-pos.example/pos'
```

If the Epson queue has a custom name, set that queue as the Windows default and append `-PrinterName 'Exact Windows printer name'`.
