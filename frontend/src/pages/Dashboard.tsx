import { DashboardView } from "@/components/dashboard/DashboardView";
import { BlocksDashboard } from "@/components/dashboard/BlocksDashboard";
import { WelcomeBanner } from "@/components/signin/WelcomeBanner";

export default function Dashboard() {
  return (
    <>
      <WelcomeBanner />
      <DashboardView />
      <BlocksDashboard />
    </>
  );
}
