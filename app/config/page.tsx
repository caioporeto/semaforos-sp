import WeightsForm from "@/components/WeightsForm";
import { getWeights } from "@/lib/dashboard";

export const dynamic = "force-dynamic";

export default async function Config() {
  return (
    <main className="page narrow">
      <a href="/" className="link">← Voltar ao dashboard</a>
      <h1>Critério de priorização</h1>
      <p className="muted">
        Nota de 0 a 100 = média ponderada de 4 fatores objetivos, cada um normalizado entre 0 e 1.
        Só recebem nota as falhas do semáforo (apagado, amarelo piscante, LED queimado); o tipo de falha não altera a ordem.
        Ajuste os pesos e os tetos; o ranking é recalculado na hora.
      </p>
      <WeightsForm initial={await getWeights()} />
    </main>
  );
}
