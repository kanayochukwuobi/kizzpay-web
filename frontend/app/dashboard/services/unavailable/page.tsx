"use client";


import AppLoading from "@/components/AppLoading";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import ServiceUnavailable from "../_components/ServiceUnavailable";

export default function UnavailableServicePage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [serviceName, setServiceName] = useState("This service");
  const [status, setStatus] = useState("coming_soon");

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  useEffect(() => {
    const syncTheme = () => setTheme(localStorage.getItem("kizzpay-dashboard-theme") === "dark" ? "dark" : "light");
    syncTheme();
    window.addEventListener("storage", syncTheme);
    window.addEventListener("kizzpay-theme-change", syncTheme);
    return () => {
      window.removeEventListener("storage", syncTheme);
      window.removeEventListener("kizzpay-theme-change", syncTheme);
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setServiceName(params.get("name") || "This service");
    setStatus(params.get("status") || "coming_soon");
  }, []);

  if (loading || !user) return <AppLoading message="Loading service information..." />;

  return <ServiceUnavailable serviceName={serviceName} status={status} theme={theme} />;
}
