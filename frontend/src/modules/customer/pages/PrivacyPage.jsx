import React from 'react';
import { ChevronLeft, ShieldCheck, ClipboardList, Settings2, Lock, Share2, UserCheck, Headphones } from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useSettings } from '@core/context/SettingsContext';

const SECTIONS = [
    { icon: ClipboardList, title: 'Information We Collect', text: 'We collect information you provide directly, such as your name, address, phone number, and payment details. We also collect usage data automatically.' },
    { icon: Settings2, title: 'How We Use Information', text: 'We use your data to process orders, improve our services, and communicate with you about promotions and updates.' },
    { icon: Lock, title: 'Data Security', text: 'We implement industry-standard security measures to protect your data. However, no method of transmission is 100% secure.' },
    { icon: Share2, title: 'Sharing of Information', text: 'We do not sell your personal data. We may share data with service providers (e.g., delivery partners) as necessary to fulfill your orders.' },
    { icon: UserCheck, title: 'Your Rights', text: 'You have the right to access, correct, or delete your personal data. Contact our support team for assistance.' },
];

const PrivacyPage = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const { settings } = useSettings();
    const appName = settings?.appName || 'App';
    const isDelivery = location.pathname.startsWith('/delivery');
    return (
        <div className="min-h-screen bg-primary font-sans">
            <header className="sticky top-0 z-30 bg-primary px-3 pt-3 pb-6">
                <div className="max-w-2xl mx-auto flex items-center">
                    <button
                        type="button"
                        aria-label="Go back"
                        onClick={() => {
                            if (window.history.state && window.history.state.idx > 0) {
                                navigate(-1);
                            } else {
                                navigate(isDelivery ? '/delivery/auth' : '/');
                            }
                        }}
                        className="p-1 rounded-full hover:bg-white/10 transition-colors"
                    >
                        <ChevronLeft size={22} className="text-white" />
                    </button>
                    <h1 className="flex-1 text-center text-[16px] font-bold text-white">Privacy Policy</h1>
                    <span className="w-[30px]" />
                </div>
            </header>

            <div className="relative z-[31] -mt-3 min-h-screen rounded-t-3xl bg-[var(--home-tint-soft,#F6F9FF)] px-3 pt-3 pb-24">
                <div className="max-w-2xl mx-auto space-y-2.5">
                    <div className="rounded-2xl bg-gradient-to-r from-[#DCEAFF] to-[#F2F7FF] p-4">
                        <div className="flex items-center gap-3">
                            <div className="h-12 w-12 shrink-0 rounded-full bg-primary flex items-center justify-center text-white shadow-md">
                                <ShieldCheck size={24} />
                            </div>
                            <div>
                                <h2 className="text-[16px] font-bold text-slate-900">Your privacy matters</h2>
                                <p className="text-[11px] font-semibold text-primary">Last updated: Oct 2025</p>
                            </div>
                        </div>
                        <p className="mt-3 text-[13px] leading-relaxed text-slate-600">
                            At {appName}, we take your privacy seriously. This Privacy Policy explains how we collect, use, and protect your personal information.
                        </p>
                    </div>

                    {SECTIONS.map(({ icon: Icon, title, text }, index) => (
                        <section key={title} className="rounded-2xl bg-white p-3 shadow-sm border border-[var(--home-line,#D6E4FF)]/60">
                            <div className="flex items-center gap-2.5">
                                <div className="h-9 w-9 shrink-0 rounded-xl bg-[var(--home-tint,#EAF2FF)] flex items-center justify-center text-primary">
                                    <Icon size={18} />
                                </div>
                                <h3 className="text-[14px] font-bold text-slate-900">{index + 1}. {title}</h3>
                            </div>
                            <p className="mt-2 text-[13px] leading-relaxed text-slate-600">{text}</p>
                        </section>
                    ))}

                    {!isDelivery && (
                        <button
                            type="button"
                            onClick={() => navigate('/support')}
                            className="w-full flex items-center justify-center gap-2 rounded-2xl bg-primary py-3 text-[14px] font-bold text-white"
                        >
                            <Headphones size={18} />
                            Contact Support
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
};

export default PrivacyPage;

