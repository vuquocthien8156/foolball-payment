import { CheckCircle, Home } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useGroupPath } from "@/contexts/GroupContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { PublicPageShell } from "@/components/PublicPageShell";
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
      <Card className="w-full text-center shadow-card">
        <CardHeader>
          <div className="mx-auto mb-4 h-16 w-16 rounded-full bg-green-100 dark:bg-emerald-500/15 flex items-center justify-center">
            <CheckCircle className="h-10 w-10 text-green-600 dark:text-emerald-400" />
          </div>
          <CardTitle className="text-2xl">{t("payment.successTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <p className="text-muted-foreground">
            {t("payment.successDesc")}
          </p>
          <Button asChild size="lg" className="w-full">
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
