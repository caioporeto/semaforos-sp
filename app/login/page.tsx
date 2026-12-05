export default async function Login({ searchParams }: { searchParams: Promise<{ erro?: string }> }) {
  const { erro } = await searchParams;
  return (
    <main className="login">
      <form action="/api/login" method="post" className="card login-card">
        <span className="logo" aria-hidden><i style={{ background: "#d64545" }} /><i style={{ background: "#f2a900" }} /><i style={{ background: "#2f9e6b" }} /></span>
        <h1>Monitoramento de Semáforos</h1>
        <p className="muted">Piloto · Município de São Paulo</p>
        <label htmlFor="password">Senha de acesso</label>
        <input id="password" name="password" type="password" autoFocus required autoComplete="current-password" />
        {erro && <p className="error">Senha incorreta.</p>}
        <button type="submit" className="primary">Entrar</button>
      </form>
    </main>
  );
}
