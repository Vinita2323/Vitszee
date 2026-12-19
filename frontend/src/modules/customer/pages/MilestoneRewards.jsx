import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '@core/api/axios';
import { toast } from 'sonner';
import { Gift, Lock, Check, Copy, ShoppingBag, ArrowRight, ChevronLeft } from 'lucide-react';

const MilestoneRewards = () => {
    const navigate = useNavigate();
    const [progress, setProgress] = useState([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        fetchProgress();
    }, []);

    const fetchProgress = async () => {
        try {
            const res = await api.get('/customer/milestones/progress');
            setProgress(res.data?.results || []);
        } catch (error) {
            toast.error("Failed to load rewards progress");
        } finally {
            setLoading(false);
        }
    };

    if (loading) {
        return (
            <div className="min-h-screen bg-gray-50 pb-20 flex justify-center items-center">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
            </div>
        );
    }

    const goals = progress.filter((item) => item.campaign);
    const unlocked = goals.filter((item) => item.isCompleted).length;

    return (
        <div className="min-h-screen bg-primary font-sans">
            <header className="sticky top-0 z-30 bg-primary px-3 pt-3 pb-6">
                <div className="max-w-lg mx-auto flex items-center">
                    <button type="button" aria-label="Go back" onClick={() => navigate(-1)} className="p-1 rounded-full hover:bg-white/10 transition-colors">
                        <ChevronLeft size={22} className="text-white" />
                    </button>
                    <h1 className="flex-1 text-center text-[16px] font-bold text-white">My Rewards</h1>
                    <span className="w-[30px]" />
                </div>
            </header>

            <div className="relative z-[31] -mt-3 min-h-screen rounded-t-3xl bg-[var(--home-tint-soft,#F6F9FF)] px-3 pt-3 pb-24">
                <div className="max-w-lg mx-auto space-y-3">
                    <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-[#DCEAFF] to-[#F2F7FF] p-4">
                        <div className="relative z-10 pr-24">
                            <h2 className="text-[17px] font-bold leading-tight text-slate-900">Rewards &amp; Milestones</h2>
                            <p className="mt-1 text-[12px] leading-snug text-slate-600">Keep shopping to unlock exclusive discounts and wallet cash!</p>
                            {goals.length > 0 && (
                                <span className="mt-2.5 inline-block rounded-full bg-primary px-3 py-1 text-[11px] font-bold text-white">
                                    {unlocked} of {goals.length} unlocked
                                </span>
                            )}
                        </div>
                        <GiftArt />
                    </div>

                    <h3 className="px-1 text-[14px] font-bold text-slate-900">Active Goals</h3>

                    {goals.length === 0 ? (
                        <div className="rounded-2xl bg-white p-6 text-center shadow-sm border border-[var(--home-line,#D6E4FF)]/60">
                            <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--home-tint,#EAF2FF)] text-primary">
                                <ShoppingBag size={26} />
                            </div>
                            <h4 className="text-[14px] font-bold text-slate-900">No Active Milestones</h4>
                            <p className="mt-0.5 text-[12px] text-slate-500">Check back later for new reward opportunities.</p>
                            <button type="button" onClick={() => navigate('/')} className="mt-4 rounded-full bg-primary px-5 py-2 text-[13px] font-bold text-white">
                                Start Shopping
                            </button>
                        </div>
                    ) : (
                        goals.map((item) => {
                            const isCompleted = item.isCompleted;
                            const camp = item.campaign;
                            const percent = Math.min(100, Math.round((item.currentProgress / camp.targetValue) * 100));
                            const Icon = isCompleted ? Gift : Lock;

                            return (
                                <div key={item._id} className="rounded-2xl bg-white p-3 shadow-sm border border-[var(--home-line,#D6E4FF)]/60">
                                    <div className="flex items-center gap-3">
                                        <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${isCompleted ? 'bg-primary text-white' : 'bg-[var(--home-tint,#EAF2FF)] text-primary'}`}>
                                            <Icon size={20} />
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <h4 className="text-[14px] font-bold leading-tight text-slate-900">{camp.name}</h4>
                                            <p className="text-[12px] capitalize text-slate-500">
                                                Reward: {String(camp.rewardType || '').replace(/_/g, ' ').toLowerCase()}
                                            </p>
                                        </div>
                                        {isCompleted && (
                                            <span className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--home-tint,#EAF2FF)] px-2.5 py-1 text-[11px] font-bold text-primary">
                                                <Check size={12} strokeWidth={3} /> Unlocked
                                            </span>
                                        )}
                                    </div>

                                    <div className="mt-3">
                                        <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--home-tint,#EAF2FF)]">
                                            <div className="h-full rounded-full bg-primary transition-all duration-1000" style={{ width: `${percent}%` }} />
                                        </div>
                                        <div className="mt-1.5 flex justify-between text-[11px] font-semibold text-slate-500">
                                            <span>{Math.min(item.currentProgress, camp.targetValue)} / {camp.targetValue}</span>
                                            <span className="text-primary">{percent}%</span>
                                        </div>
                                    </div>

                                    {isCompleted && item.couponId && (
                                        <div className="mt-2.5 flex items-center justify-between rounded-xl border border-dashed border-primary/50 bg-[var(--home-tint-soft,#F6F9FF)] px-3 py-2">
                                            <div>
                                                <p className="text-[10px] font-semibold uppercase text-slate-500">Your Coupon Code</p>
                                                <p className="font-mono text-[15px] font-bold text-primary">{item.couponId.code}</p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    navigator.clipboard.writeText(item.couponId.code);
                                                    toast.success("Coupon copied!");
                                                }}
                                                className="flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-[12px] font-bold text-white"
                                            >
                                                <Copy size={13} /> Copy
                                            </button>
                                        </div>
                                    )}

                                    {!isCompleted && (
                                        <button type="button" onClick={() => navigate('/')} className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-full bg-[var(--home-tint,#EAF2FF)] py-2 text-[12px] font-bold text-primary">
                                            Shop now to unlock <ArrowRight size={14} />
                                        </button>
                                    )}
                                </div>
                            );
                        })
                    )}
                </div>
            </div>
        </div>
    );
};

const GiftArt = () => (
    <svg aria-hidden="true" viewBox="0 0 100 100" className="absolute right-2 top-1/2 h-24 w-24 -translate-y-1/2">
        <rect x="18" y="46" width="64" height="44" rx="6" fill="#3B82F6" />
        <rect x="12" y="32" width="76" height="18" rx="5" fill="#1463E8" />
        <rect x="43" y="32" width="14" height="58" fill="#fff" opacity="0.9" />
        <path d="M50 32C40 8 18 14 26 26C31 33 43 32 50 32ZM50 32C60 8 82 14 74 26C69 33 57 32 50 32Z" fill="#0F4FBD" />
        <circle cx="12" cy="68" r="4" fill="#BFD6FF" />
        <circle cx="90" cy="18" r="5" fill="#BFD6FF" />
    </svg>
);

export default MilestoneRewards;
