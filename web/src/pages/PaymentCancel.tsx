import { XCircle, Home, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Link } from "react-router-dom";
import { useGroup, useGroupPath } from "@/contexts/GroupContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { PublicLanguageSwitcher } from "@/components/PublicLanguageSwitcher";
import { groupKindOf } from "@/lib/groups";

const PaymentCancel = () => {
  const groupPath = useGroupPath();
  const { group } = useGroup();
  const { t } = useLanguage();
  const retryPath = groupKindOf(group) === "shared_bills" ? groupPath("public") : groupPath("public/pay");

  return (
    <div className="min-h-screen bg-primary flex flex-col items-center justify-center p-4 gap-4">
      <div className="w-full max-w-md flex justify-end">
        <PublicLanguageSwitcher variant="on-primary" />
      </div>
      <Card className="w-full max-w-md text-center shadow-card-hover">
        <CardHeader>
          <div className="mx-auto mb-4 h-16 w-16 rounded-full bg-red-100 flex items-center justify-center">
            <XCircle className="h-10 w-10 text-red-600" />
          </div>
          <CardTitle className="text-2xl">{t("payment.cancelTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <p className="text-muted-foreground">
            {t("payment.cancelDesc")}
          </p>
          <div className="flex flex-col gap-3">
            <Button asChild size="lg" className="w-full">
              <Link to={retryPath}>
                <RefreshCw className="mr-2 h-5 w-5" />
                {t("payment.retryPay")}
              </Link>
            </Button>
            <Button asChild variant="outline" size="lg" className="w-full">
              <Link to={groupPath("public")}>
                <Home className="mr-2 h-5 w-5" />
                {t("payment.backGroupHome")}
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
};

export default PaymentCancel;
