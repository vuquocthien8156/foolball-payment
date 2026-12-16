import { Link, useLocation, useParams } from "react-router-dom";
import { DEFAULT_GROUP_ID, groupPath, isValidGroupId } from "@/lib/groups";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Home } from "lucide-react";

const NotFound = () => {
  const { groupId } = useParams();
  const home = groupPath(groupId && isValidGroupId(groupId) ? groupId : DEFAULT_GROUP_ID, "public");
  const location = useLocation();

  useEffect(() => {
    console.error(
      "404 Error: User attempted to access non-existent route:",
      location.pathname
    );
  }, [location.pathname]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-b from-[#FFF8FA] via-background to-[#FFF4F7] p-4">
      <Card className="w-full max-w-md text-center shadow-card">
        <CardContent className="pt-10 pb-8 px-6 space-y-5">
          <div className="inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10 text-primary text-2xl font-extrabold tabular-nums">
            404
          </div>
          <div className="space-y-1.5">
            <h1 className="text-2xl font-bold text-foreground">Oops! Page not found</h1>
            <p className="text-sm text-muted-foreground break-all">{location.pathname}</p>
          </div>
          <Button asChild size="lg" className="w-full">
            <Link to={home}>
              <Home className="mr-2 h-4 w-4" />
              Return to Home
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
};

export default NotFound;
