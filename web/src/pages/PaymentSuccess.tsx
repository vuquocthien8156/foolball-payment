import { CheckCircle, Home } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useGroupPath } from "@/contexts/GroupContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { PublicLanguageSwitcher } from "@/components/PublicLanguageSwitcher";
import { Link } from "react-router-dom";

const PaymentSuccess = () => {
  const groupPath = useGroupPath();
  const { t } = useLanguage();
  return (
    <div className="min-h-screen bg-primary flex flex-col items-center justify-center p-4 gap-4">
      <div className="w-full max-w-md flex justify-end">
        <PublicLanguageSwitcher variant="on-primary" />
      </div>
      <Card className="w-full max-w-md text-center shadow-card-hover">
        <CardHeader>
          <div className="mx-auto mb-4 h-16 w-16 rounded-full bg-green-100 flex items-center justify-center">
            <CheckCircle className="h-10 w-10 text-green-600" />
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
    </div>
  );
};

export default PaymentSuccess;
