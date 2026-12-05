import WeightsForm from "@/components/WeightsForm";
import { getWeights } from "@/lib/dashboard";

export const dynamic = "force-dynamic";

export default async function Config() {
  return (
    <main className="page narrow">
      <a href="/" className="link">← Voltar ao dashboard</a>
      <h1>Critério de priorização</h1>
      <p className="muted">
        Nota de 0 a 100 = média ponderada de 5 fatores, cada um normalizado entre 0 e 1.
        Ajuste os pesos e as notas; o ranking é recalculado na hora.
      </p>
      <WeightsForm initial={await getWeights()} />
    </main>
  );
}
