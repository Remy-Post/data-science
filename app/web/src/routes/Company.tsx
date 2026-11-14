import { useParams } from "react-router";
import { EmptyState, Page, Plate } from "../ui";
import { NotFound } from "./NotFound";

const TICKER = /^[A-Za-z]{1,5}([.-][A-Za-z])?$/;

export function Company() {
  const { ticker = "" } = useParams();
  if (!TICKER.test(ticker)) return <NotFound />;
  const symbol = ticker.toUpperCase();

  return (
    <Page
      wide
      title={<span className="font-mono text-24 font-medium md:text-32">{symbol}</span>}
      documentTitle={symbol}
      lead="Its past earnings-day moves, its live predictions and the move options priced in."
    >
      <Plate className="mt-12">
        <EmptyState title="This page is not built yet.">
          It will show how {symbol} has moved on past earnings days and what each model predicted for it in the live window.
        </EmptyState>
      </Plate>
    </Page>
  );
}
