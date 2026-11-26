import { redirect } from "next/navigation";
import { todayStr } from "@/lib/dates";
export default function P() {
  redirect(`/closing/${todayStr()}`);
}
