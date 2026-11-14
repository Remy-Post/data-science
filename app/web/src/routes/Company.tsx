import { useParams } from "react-router";
import { EmptyState, Nb, Page, Plate } from "../ui";
import { NotFound } from "./NotFound";

const TICKER = /^[A-Za-z]{1,5}([.-][A-Za-z])?$/;

export function Company() {
  const { ticker = "" } = useParams();
  if (!TICKER.test(ticker)) return <NotFound />;
  const symbol = ticker.toUpperCase();

  return (
    <Page
      title={<span className="font-mono font-medium tracking-normal">{symbol}</span>}
      documentTitle={symbol}
      lead={
        <>
          Its past <Nb>earnings-day</Nb> moves, its live predictions and the move options priced in.
        </>
      }
    >
      <Plate>
        <EmptyState title="This page is not built yet.">
          It will show how {symbol} has moved on past earnings days and what each model predicted for it in the live window.
        </EmptyState>
      </Plate>
    </Page>
  );
}
