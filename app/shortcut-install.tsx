import { Download } from "lucide-react";
import { uiText } from "@/lib/ui-language.mjs";

export default function ShortcutInstall() {
  return <a className="health-button primary" href="/api/apple-shortcut" download="Daily-Pantry-Health-v4.shortcut">
    <Download size={16} aria-hidden/>{uiText("Download iPhone shortcut v4")}
  </a>;
}
