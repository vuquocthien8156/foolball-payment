import { XCircle, Home, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Link } from "react-router-dom";
import { useGroup, useGroupPath } from "@/contexts/GroupContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { PublicPageShell } from "@/components/PublicPageShell";
import { groupKindOf, scopedKey } from "@/lib/groups";

const PaymentCancel = () => {
  const groupPath = useGroupPath();
  const { group, groupId } = useGroup();
  const { t } = useLanguage();
  const opponentId = window.sessionStorage?.getItem(scopedKey("opponentPayLink", groupId));
  const payPath = opponentId
    ? `${groupPath("public/pay")}?opponent=${encodeURIComponent(opponentId)}`
    : groupPath("public/pay");
  const retryPath = groupKindOf(group) === "shared_bills" ? groupPath("public") : payPath;

  return (
    <PublicPageShell
      backTo={groupPath("public")}
      currentSubPath="public"
      maxWidth="md"
      centered
    >
      <Card className="w-full text-center shadow-card">
        <CardHeader>
          <div className="mx-auto mb-4 h-16 w-16 rounded-full bg-red-100 dark:bg-red-500/15 flex items-center justify-center">
            <XCircle className="h-10 w-10 text-red-600 dark:text-red-400" />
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
    </PublicPageShell>
  );
};

export default PaymentCancel;
