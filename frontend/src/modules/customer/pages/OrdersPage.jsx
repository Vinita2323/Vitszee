import React, { useEffect, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { ArrowRight, Check, ChevronDown, ChevronLeft, Headphones, Loader2, Package, Truck } from 'lucide-react';
import { customerApi } from '../services/customerApi';
import { getOrderStatusLabel, getLegacyStatusFromOrder } from '@/shared/utils/orderStatus';
import { applyCloudinaryTransform } from '@/core/utils/imageUtils';
import { cn } from '@/lib/utils';
import { useBlueTheme } from '../utils/useBlueTheme';

const FILTERS = [
    { id: 'all', label: 'All', statuses: null },
    { id: 'processing', label: 'Processing', statuses: ['pending', 'confirmed', 'packed'] },
    { id: 'shipped', label: 'Shipped', statuses: ['out_for_delivery'] },
    { id: 'delivered', label: 'Delivered', statuses: ['delivered'] },
    { id: 'cancelled', label: 'Cancelled', statuses: ['cancelled'] },
];

const BADGES = {
    delivered: 'bg-[#EAF2FF] text-[#1463E8]',
    cancelled: 'bg-[#FDECEC] text-[#B91C1C]',
    out_for_delivery: 'bg-[#FFF6D6] text-[#92600A]',
};

const formatDateTime = (value) => {
    if (!value) return '';
    const date = new Date(value);
    const day = date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    const time = date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    return `${day} • ${time}`;
};

/** Progress of one order. A time is shown only when the order actually recorded it. */
const getSteps = (order, status) => {
    const placed = { label: 'Order Placed', at: order.createdAt, done: true };
    if (status === 'cancelled') {
        return [placed, { label: 'Cancelled', at: order.cancelledAt, done: true }];
    }
    const reached = { pending: 0, confirmed: 1, packed: 1, out_for_delivery: 2, delivered: 3 }[status] ?? 0;
    return [
        placed,
        { label: 'Order Confirmed', at: order.sellerAcceptedAt || order.acceptedAt, done: reached >= 1 },
        { label: 'Out for Delivery', at: order.outForDeliveryAt, done: reached >= 2 },
        { label: 'Delivered', at: order.deliveredAt, done: reached >= 3 },
    ];
};

const OrderCard = ({ order, isOpen, onToggle }) => {
    const status = getLegacyStatusFromOrder(order);
    const item = order.items?.[0];
    const extra = (order.items?.length || 0) - 1;

    return (
        <article className="rounded-2xl bg-white p-3 shadow-sm border border-slate-100">
            <div className="flex gap-3">
                <div className="h-16 w-16 shrink-0 overflow-hidden rounded-xl bg-[var(--home-tint-soft,#F6F9FF)] flex items-center justify-center">
                    {item?.image ? (
                        <img src={applyCloudinaryTransform(item.image)} alt={item.name || ''} loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                        <Package size={24} className="text-slate-400" />
                    )}
                </div>

                <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                        <h3 className="text-[13px] font-bold text-[var(--home-ink,#0F1E3D)] truncate">Order #{order.orderId.slice(-6)}</h3>
                        <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold', BADGES[status] || 'bg-[var(--home-tint,#EAF2FF)] text-primary')}>
                            {getOrderStatusLabel(order)}
                        </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500">{formatDateTime(order.createdAt)}</p>
                    <p className="text-[11px] text-slate-500 truncate">
                        {item?.name}
                        {extra > 0 && ` +${extra} more`}
                    </p>
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                        <p className="text-[12px] text-slate-600">
                            Total: <span className="text-[14px] font-bold text-[var(--home-ink,#0F1E3D)]">₹{order.pricing?.total}</span>
                        </p>
                        <Link
                            to={`/orders/${order.orderId}`}
                            className="flex items-center gap-1 rounded-full bg-[var(--home-tint,#EAF2FF)] px-3 py-1.5 text-[11px] font-bold text-primary active:scale-95 transition-transform">
                            View Details <ArrowRight size={13} />
                        </Link>
                    </div>
                </div>
            </div>

            <button
                type="button"
                onClick={onToggle}
                aria-expanded={isOpen}
                className="mt-2 flex w-full items-center justify-center gap-1 border-t border-slate-100 pt-2 text-[11px] font-semibold text-slate-500">
                {isOpen ? 'Hide progress' : 'Show progress'}
                <ChevronDown size={14} className={cn('transition-transform', isOpen && 'rotate-180')} />
            </button>

            {isOpen && (
                <div className="mt-2 flex items-center justify-between gap-3 rounded-xl bg-[var(--home-tint-soft,#F6F9FF)] p-3">
                    <ol className="flex-1">
                        {getSteps(order, status).map((step, index, steps) => (
                            <li key={step.label} className="flex gap-2.5">
                                <div className="flex flex-col items-center">
                                    <span className={cn('flex h-4 w-4 items-center justify-center rounded-full', step.done ? 'bg-primary text-white' : 'border-2 border-slate-300 bg-white')}>
                                        {step.done && <Check size={10} strokeWidth={4} />}
                                    </span>
                                    {index < steps.length - 1 && (
                                        <span className={cn('w-0.5 flex-1 min-h-[14px]', steps[index + 1].done ? 'bg-primary' : 'bg-slate-200')} />
                                    )}
                                </div>
                                <div className="pb-2">
                                    <p className={cn('text-[12px] font-bold leading-4', step.done ? 'text-[var(--home-ink,#0F1E3D)]' : 'text-slate-400')}>{step.label}</p>
                                    {step.done && step.at && <p className="text-[10px] text-slate-500">{formatDateTime(step.at)}</p>}
                                </div>
                            </li>
                        ))}
                    </ol>
                    <div aria-hidden="true" className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-[#DCEAFF] to-[#F2F7FF]">
                        <Truck size={30} className="text-primary" />
                    </div>
                </div>
            )}
        </article>
    );
};

const OrdersPage = () => {
    const navigate = useNavigate();
    const [orders, setOrders] = useState([]);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const [filter, setFilter] = useState('all');
    // undefined = nothing chosen yet, so the newest order is shown open.
    const [openId, setOpenId] = useState(undefined);
    useBlueTheme();

    useEffect(() => {
        const fetchOrders = async () => {
            try {
                const response = await customerApi.getMyOrders();
                // Backend uses handleResponse():
                // - arrays => { results: [...] }
                // - objects => { result: { items: [...] } }
                const payload = response?.data;
                const items = payload?.result?.items || payload?.results || [];
                setOrders(Array.isArray(items) ? items : []);
            } catch (error) {
                console.error('Failed to fetch orders:', error);
                setFailed(true);
            } finally {
                setLoading(false);
            }
        };

        fetchOrders();
    }, []);

    const statuses = FILTERS.find((f) => f.id === filter)?.statuses;
    const visible = statuses ? orders.filter((o) => statuses.includes(getLegacyStatusFromOrder(o))) : orders;
    const expandedId = openId === undefined ? visible[0]?._id : openId;

    return (
        <div className="min-h-screen bg-primary">
            <header className="sticky top-0 z-30 bg-primary px-3 pt-3 pb-6">
                <div className="max-w-2xl mx-auto flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <button type="button" aria-label="Go back" onClick={() => navigate(-1)} className="p-1 rounded-full hover:bg-white/10 transition-colors">
                            <ChevronLeft size={22} className="text-white" />
                        </button>
                        <h1 className="text-[17px] font-bold text-white tracking-tight">My Orders</h1>
                    </div>
                    <button type="button" aria-label="Help and support" onClick={() => navigate('/support')} className="p-1.5 rounded-full hover:bg-white/10 transition-colors">
                        <Headphones size={20} className="text-white" />
                    </button>
                </div>
            </header>

            <div className="relative z-[31] -mt-3 min-h-screen rounded-t-3xl bg-[var(--home-tint-soft,#F6F9FF)] pb-24">
                <div className="max-w-2xl mx-auto px-3">
                    <div className="flex gap-2 overflow-x-auto no-scrollbar py-3">
                        {FILTERS.map((f) => (
                            <button
                                key={f.id}
                                type="button"
                                onClick={() => { setFilter(f.id); setOpenId(undefined); }}
                                className={cn(
                                    'shrink-0 rounded-full border px-4 py-1.5 text-[12px] font-semibold transition-colors',
                                    filter === f.id ? 'border-primary bg-primary text-white' : 'border-slate-200 bg-white text-slate-600',
                                )}>
                                {f.label}
                            </button>
                        ))}
                    </div>

                    {loading ? (
                        <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500">
                            <Loader2 className="animate-spin text-primary" size={20} /> Loading your orders…
                        </div>
                    ) : visible.length === 0 ? (
                        <div className="flex flex-col items-center py-16 text-center">
                            <Package size={52} className="text-slate-300 mb-3" />
                            <h3 className="text-[15px] font-bold text-[var(--home-ink,#0F1E3D)]">
                                {failed ? 'Could not load your orders' : orders.length ? 'No orders here' : 'No orders yet'}
                            </h3>
                            <p className="mt-1 max-w-[260px] text-[13px] text-slate-500">
                                {failed
                                    ? 'Please check your connection and open this page again.'
                                    : orders.length
                                        ? 'You have no orders with this status.'
                                        : 'When you place an order, it will appear here so you can track it easily.'}
                            </p>
                            {!failed && !orders.length && (
                                <Link to="/" className="mt-5 rounded-full bg-primary px-7 py-2.5 text-sm font-bold text-white">
                                    Start Shopping
                                </Link>
                            )}
                        </div>
                    ) : (
                        <div className="space-y-3">
                            {visible.map((order) => (
                                <OrderCard
                                    key={order._id}
                                    order={order}
                                    isOpen={expandedId === order._id}
                                    onToggle={() => setOpenId(expandedId === order._id ? null : order._id)}
                                />
                            ))}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default OrdersPage;
