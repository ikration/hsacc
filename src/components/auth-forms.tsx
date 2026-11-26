"use client";
import { ActionForm, Submit } from "./forms";
import { loginAction, setupOwnerAction } from "@/lib/actions";
import { Field, inputCls } from "./ui";

export function LoginForm() {
  return (
    <ActionForm action={loginAction} className="space-y-3">
      <Field label="Username">
        <input name="username" autoComplete="username" autoCapitalize="none" required className={inputCls} />
      </Field>
      <Field label="Password">
        <input name="password" type="password" autoComplete="current-password" required className={inputCls} />
      </Field>
      <Submit className="min-h-11 w-full rounded-lg bg-navy font-semibold text-white">Log in</Submit>
    </ActionForm>
  );
}

export function SetupForm() {
  return (
    <ActionForm action={setupOwnerAction} className="space-y-3">
      <Field label="Your name">
        <input name="name" required className={inputCls} />
      </Field>
      <Field label="Username">
        <input name="username" autoCapitalize="none" required minLength={3} className={inputCls} />
      </Field>
      <Field label="Password (8+ characters)">
        <input name="password" type="password" required minLength={8} autoComplete="new-password" className={inputCls} />
      </Field>
      <Submit className="min-h-11 w-full rounded-lg bg-navy font-semibold text-white">Create owner account</Submit>
    </ActionForm>
  );
}
