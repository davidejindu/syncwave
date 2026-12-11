import { redirect } from "next/navigation";

// The dashboard is the only page, so the home page just sends people there.
export default function Home() {
  redirect("/dashboard");
}
