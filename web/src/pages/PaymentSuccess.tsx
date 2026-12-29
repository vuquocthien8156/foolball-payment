import { Home } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useGroupPath } from "@/contexts/GroupContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { PublicPageShell } from "@/components/PublicPageShell";
import { FireConfetti } from "@/components/FireConfetti";
import { Link } from "react-router-dom";

const PaymentSuccess = () => {
  const groupPath = useGroupPath();
  const { t } = useLanguage();
  return (
    <PublicPageShell
      backTo={groupPath("public")}
      currentSubPath="public"
      maxWidth="md"
      centered
    >
      <FireConfetti />
      <Card className="w-full text-center shadow-card animate-fade-up relative z-10">
        <CardHeader>
          <div className="mx-auto mb-4 h-16 w-16 rounded-full bg-green-100 dark:bg-emerald-500/15 flex items-center justify-center animate-pop-in">
            <svg
              viewBox="0 0 48 48"
              className="h-10 w-10 text-green-600 dark:text-emerald-400"
              fill="none"
              aria-hidden="true"
            >
              <circle
                cx="24"
                cy="24"
                r="20"
                stroke="currentColor"
                strokeWidth="3.5"
                strokeOpacity="0.25"
              />
              <path
                d="M14.5 24.5L21 31L34 17.5"
                stroke="currentColor"
                strokeWidth="4"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="animate-check-draw"
              />
            </svg>
          </div>
          <CardTitle className="text-2xl">{t("payment.successTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <p className="text-muted-foreground">
            {t("payment.successDesc")}
          </p>
          <Button asChild size="lg" className="w-full active:scale-[0.98] transition-transform">
            <Link to={groupPath("public")}>
              <Home className="mr-2 h-5 w-5" />
              {t("payment.backHome")}
            </Link>
          </Button>
        </CardContent>
      </Card>
    </PublicPageShell>
  );
};

export default PaymentSuccess;
