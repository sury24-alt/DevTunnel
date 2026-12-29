"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { call } from "@/lib/api";
import { safePath } from "@/lib/utils";

export function LoginForm() {
  const next = safePath(useSearchParams().get("next"));
  const [signup, setSignup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState("");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email"));
    setBusy(true);
    setError("");
    try {
      const r = await call<{ confirm: boolean }>("POST", "/api/session", { signup, email, password: form.get("password") });
      if (r.confirm) {
        setConfirm(email);
        setSignup(false);
      } else {
        // A full load, so that nothing of a previous account stays in memory.
        location.assign(next);
        return;
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">{signup ? "Create your account" : "Sign in"}</h1>
      {confirm && <p role="status">We sent a confirmation link to {confirm}. Open it, then sign in here.</p>}
      <Field label="E-mail">
        {(ids) => <Input {...ids} name="email" type="email" autoComplete="email" required autoFocus />}
      </Field>
      <Field label="Password" hint={signup ? "At least 8 characters." : undefined}>
        {(ids) => (
          <Input {...ids} name="password" type="password" minLength={8} autoComplete={signup ? "new-password" : "current-password"} required />
        )}
      </Field>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        {signup ? "Create account" : "Sign in"}
      </Button>
      <p className="text-muted-foreground">
        {signup ? "Already have an account?" : "New here?"}{" "}
        <button
          type="button"
          className="font-medium text-primary underline underline-offset-4"
          onClick={() => {
            setSignup(!signup);
            setError("");
          }}
        >
          {signup ? "Sign in" : "Create an account"}
        </button>
      </p>
    </form>
  );
}
