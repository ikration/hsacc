import { useState } from "react";
import { api, saveToken, type User } from "./api";

export function Login({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!username.trim() || !password) {
      setError("Enter your username and password.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await api<{ token: string; user: User }>("/login", { method: "POST", body: { username: username.trim(), password } });
      await saveToken(r.token);
      onLoggedIn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <div className="login-brand">
        <img className="login-logo" src="hs-logo.png" alt="Husaini Shop" />
        <p>Shop accounts, sales and stock</p>
      </div>
      <form className="login-card" onSubmit={submit} noValidate>
        <h1>Log in</h1>
        <label className="field">
          <span>Username</span>
          <input className="input" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} enterKeyHint="next" />
        </label>
        <label className="field">
          <span>Password</span>
          <div className="pw">
            <input className="input" type={show ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} enterKeyHint="go" />
            <button type="button" className="link" onClick={() => setShow(!show)}>
              {show ? "Hide" : "Show"}
            </button>
          </div>
        </label>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        <button className="btn primary big block" type="submit" disabled={busy}>
          {busy ? "Logging in…" : "Log in"}
        </button>
        <p className="hint center">Use the same username and password as the Husaini Shop portal.</p>
      </form>
    </div>
  );
}
