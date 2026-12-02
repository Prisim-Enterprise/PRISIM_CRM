import { useLocation } from 'react-router-dom';
import { SpeedInsights } from '@vercel/speed-insights/react';

/**
 * Pages whose URL ends in (or contains) a record id. Add to this list when adding an ":id" route,
 * otherwise its real ids are sent to Vercel.
 */
const RECORD_PAGES =
  /^\/(leads|clients|feedback|quotations|payslips|accounting\/(?:projects|invoices|purchase-receipts|client-analysis|payroll\/(?:runs|payslips)))\/[^/]+/i;

const toRoute = (pathname: string) => pathname.replace(RECORD_PAGES, '/$1/[id]');

type BeforeSend = NonNullable<Parameters<typeof SpeedInsights>[0]['beforeSend']>;

/** Drops record ids, query strings and hashes (sign-in links can carry tokens) before anything is sent. */
const beforeSend: BeforeSend = (event) => {
  const { origin, pathname } = new URL(event.url, window.location.origin);
  const route = toRoute(pathname);
  return { ...event, url: origin + route, route };
};

/** Vercel Speed Insights. Must be rendered inside the router. */
export default function PageSpeed() {
  const { pathname } = useLocation();
  return <SpeedInsights route={toRoute(pathname)} beforeSend={beforeSend} />;
}
