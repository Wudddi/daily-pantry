import templates from "@/lib/apple-shortcut.json";
import { getUiLanguage } from "@/lib/ui-language.mjs";

// Deliver the reviewed immutable asset only. No user state or credentials
// are part of the shortcut. The optional destination is supplied on iPhone.
export function GET() {
  const template = templates[getUiLanguage()];
  const bytes = Uint8Array.from(atob(template.base64), char => char.charCodeAt(0));
  return new Response(bytes, { headers: {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": 'attachment; filename="Daily-Pantry-Health-v5.shortcut"',
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  } });
}
