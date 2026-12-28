import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import App from "./App.tsx";
import "./index.css";
import { AuthProvider } from "./contexts/AuthContext";
import { PWAInstallProvider } from "./contexts/PWAInstallContext";
import { LanguageProvider } from "./contexts/LanguageContext";


createRoot(document.getElementById("root")!).render(
  <ThemeProvider
    attribute="class"
    defaultTheme="system"
    enableSystem
    disableTransitionOnChange
  >
    <LanguageProvider>
      <AuthProvider>
        <PWAInstallProvider>
          <App />
        </PWAInstallProvider>
      </AuthProvider>
    </LanguageProvider>
  </ThemeProvider>
);
