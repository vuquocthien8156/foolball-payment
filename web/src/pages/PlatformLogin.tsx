import { Navigate, useLocation } from "react-router-dom";

const PlatformLogin = () => {
  const { search } = useLocation();
  return <Navigate to={`/login${search}`} replace />;
};

export default PlatformLogin;
