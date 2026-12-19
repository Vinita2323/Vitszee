import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import Card from '@shared/components/ui/Card';
import { adminDelhiveryApi } from '../services/api/delhiveryApi';

const money = (value) => `₹${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const button = 'px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 disabled:opacity-50';

const OrderLink = ({ id }) => (
    <Link to={`/admin/orders/view/${id}`} className="font-semibold text-sky-700 underline">{id}</Link>
);

/** Delhivery same-city orders that need a decision, and the COD cash Delhivery owes. */
const DelhiveryLocal = () => {
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(null);

    const load = useCallback(async () => {
        try {
            const res = await adminDelhiveryApi.getDelhiveryLocalOverview();
            setData(res.data.result);
        } catch (error) {
            toast.error(error.response?.data?.message || 'Could not load Delhivery orders');
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    const run = async (orderId, action, success) => {
        setBusy(orderId);
        try {
            await action();
            toast.success(success);
            await load();
        } catch (error) {
            toast.error(error.response?.data?.message || 'Action failed');
        } finally {
            setBusy(null);
        }
    };

    const rebook = (row) => {
        const warning = row.bookingUncertain
            ? 'Delhivery did not confirm the last booking. Check the Delhivery panel first: a rider may already be assigned. Book another?'
            : `Book a new rider for ${row.internalOrderId}?`;
        if (!window.confirm(warning)) return;
        run(row.internalOrderId, () => adminDelhiveryApi.rebookDelhiveryLocal(row.internalOrderId), 'Rider booked');
    };

    const courier = (row) => {
        const warning = row.bookingUncertain
            ? 'Delhivery did not confirm the last booking. Check the Delhivery panel first: a rider may already be assigned. Send by courier?'
            : `Send ${row.internalOrderId} by courier instead?`;
        if (!window.confirm(warning)) return;
        run(row.internalOrderId, () => adminDelhiveryApi.createDelhiveryShipment(row.internalOrderId), 'Courier shipment created');
    };

    const received = (row) => {
        const reference = window.prompt(`${money(row.codRemittance?.amount)} received for ${row.internalOrderId}. Payment reference (optional):`);
        if (reference === null) return;
        run(row.internalOrderId, () => adminDelhiveryApi.markDelhiveryCodReceived(row.internalOrderId, reference), 'Marked as received');
    };

    if (!data) return <div className="p-6 text-sm text-slate-500">Loading…</div>;

    return (
        <div className="space-y-6 p-4">
            <div className="flex items-center justify-between">
                <h1 className="text-xl font-bold">Delhivery Same-City</h1>
                <button type="button" className={button} onClick={load}>Refresh</button>
            </div>

            <Card className="p-4">
                <h2 className="font-bold mb-3">Orders that need action ({data.needsAction.length})</h2>
                {data.needsAction.length === 0 && <p className="text-sm text-slate-500">None.</p>}
                {data.needsAction.map((row) => (
                    <div key={row.internalOrderId} className="border-t border-slate-100 py-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                            <OrderLink id={row.internalOrderId} />
                            <p className="text-xs text-slate-500 break-words">{row.reason || 'Rider booking stopped'}</p>
                        </div>
                        <div className="flex gap-2">
                            <button type="button" className={button} disabled={busy === row.internalOrderId} onClick={() => rebook(row)}>Book rider again</button>
                            <button type="button" className={button} disabled={busy === row.internalOrderId} onClick={() => courier(row)}>Send by courier</button>
                        </div>
                    </div>
                ))}
                <p className="text-xs text-slate-500 mt-2">To cancel an order instead, open it and change its status.</p>
            </Card>

            <Card className="p-4">
                <h2 className="font-bold mb-3">COD Delhivery owes you: {money(data.totals.pending)}</h2>
                {data.codPending.length === 0 && <p className="text-sm text-slate-500">Nothing pending.</p>}
                {data.codPending.map((row) => (
                    <div key={row.internalOrderId} className="border-t border-slate-100 py-3 flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <OrderLink id={row.internalOrderId} />
                            <p className="text-xs text-slate-500">{row.awbNumber} · {money(row.codRemittance?.amount)}</p>
                        </div>
                        <button type="button" className={button} disabled={busy === row.internalOrderId} onClick={() => received(row)}>Mark received</button>
                    </div>
                ))}
            </Card>

            <Card className="p-4">
                <h2 className="font-bold mb-3">COD received: {money(data.totals.received)}</h2>
                {data.codReceived.length === 0 && <p className="text-sm text-slate-500">Nothing yet.</p>}
                {data.codReceived.map((row) => (
                    <div key={row.internalOrderId} className="border-t border-slate-100 py-2 text-sm">
                        <OrderLink id={row.internalOrderId} /> · {money(row.codRemittance?.amount)}
                        {row.codRemittance?.reference ? ` · ${row.codRemittance.reference}` : ''}
                    </div>
                ))}
                <p className="text-xs text-slate-500 mt-2">Lists show the latest 200 orders.</p>
            </Card>
        </div>
    );
};

export default DelhiveryLocal;
