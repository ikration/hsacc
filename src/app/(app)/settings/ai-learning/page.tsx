import { redirect } from "next/navigation";

/** The old Shop Agent Learning page (with the Analyse button) is replaced by the AI Learning Centre. */
export default function OldLearningPage() {
  redirect("/ai-learning-centre");
}
