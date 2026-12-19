import React from 'react';
import { ChevronLeft, Truck, Heart, ShoppingBag, Smile, BadgeCheck, ShieldCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useSettings } from '@core/context/SettingsContext';

const VALUES = [
    { icon: Smile, title: 'Customer First', text: 'Your satisfaction is our top priority.' },
    { icon: BadgeCheck, title: 'Quality Assurance', text: 'We deliver only the freshest and best products.' },
    { icon: ShieldCheck, title: 'Speed with Safety', text: 'Fast delivery without compromising on safety standards.' },
];

const AboutPage = () => {
    const navigate = useNavigate();
    const { settings } = useSettings();
    const appName = settings?.appName || 'App';
    return (
        <div className="min-h-screen bg-primary font-sans">
            <header className="sticky top-0 z-30 bg-primary px-3 pt-3 pb-6">
                <div className="max-w-3xl mx-auto flex items-center">
                    <button type="button" aria-label="Go back" onClick={() => navigate(-1)} className="p-1 rounded-full hover:bg-white/10 transition-colors">
                        <ChevronLeft size={22} className="text-white" />
                    </button>
                    <h1 className="flex-1 text-center text-[16px] font-bold text-white">About Us</h1>
                    <span className="w-[30px]" />
                </div>
            </header>

            <div className="relative z-[31] -mt-3 min-h-screen rounded-t-3xl bg-[var(--home-tint-soft,#F6F9FF)] px-3 pt-3 pb-24">
                <div className="max-w-3xl mx-auto space-y-2.5">
                    <div className="rounded-2xl bg-gradient-to-r from-[#DCEAFF] to-[#F2F7FF] p-5 text-center">
                        <div className="mx-auto h-14 w-14 rounded-full bg-primary flex items-center justify-center text-white shadow-md">
                            <ShoppingBag size={26} />
                        </div>
                        <h2 className="mt-2.5 text-[20px] font-bold text-slate-900">{appName}</h2>
                        <p className="mt-0.5 text-[13px] text-slate-600">Delivering happiness to your doorstep in minutes.</p>
                    </div>

                    <section className="rounded-2xl bg-white p-3 shadow-sm border border-[var(--home-line,#D6E4FF)]/60">
                        <div className="flex items-center gap-2.5">
                            <div className="h-9 w-9 shrink-0 rounded-xl bg-[var(--home-tint,#EAF2FF)] flex items-center justify-center text-primary">
                                <Truck size={18} />
                            </div>
                            <h3 className="text-[14px] font-bold text-slate-900">Our Mission</h3>
                        </div>
                        <p className="mt-2 text-[13px] leading-relaxed text-slate-600">
                            To revolutionize quick commerce by providing the fastest, most reliable delivery of daily essentials, ensuring quality and convenience for every household.
                        </p>
                    </section>

                    <section className="rounded-2xl bg-white p-3 shadow-sm border border-[var(--home-line,#D6E4FF)]/60">
                        <div className="flex items-center gap-2.5">
                            <div className="h-9 w-9 shrink-0 rounded-xl bg-[var(--home-tint,#EAF2FF)] flex items-center justify-center text-primary">
                                <Heart size={18} />
                            </div>
                            <h3 className="text-[14px] font-bold text-slate-900">Our Values</h3>
                        </div>
                        <ul className="mt-1 divide-y divide-slate-100">
                            {VALUES.map(({ icon: Icon, title, text }) => (
                                <li key={title} className="flex items-start gap-3 py-2.5 last:pb-0">
                                    <Icon size={20} className="mt-0.5 shrink-0 text-primary" />
                                    <div>
                                        <p className="text-[13px] font-bold text-slate-800">{title}</p>
                                        <p className="text-[12px] leading-snug text-slate-500">{text}</p>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </section>

                    <p className="text-center pt-1 text-[11px] text-slate-400">© {new Date().getFullYear()} {appName}. All rights reserved.</p>
                </div>
            </div>
        </div>
    );
};

export default AboutPage;
