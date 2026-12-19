import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Phone, Mail, ChevronDown, ChevronRight, FileText, ShieldCheck, ChevronLeft, Headphones, HelpCircle } from 'lucide-react';
import { useSettings } from '@core/context/SettingsContext';
import axiosInstance from '@core/api/axios';
import { getJSON, setJSON, STORAGE_KEYS } from '@core/utils/storage';

const FAQ_CACHE_KEY = STORAGE_KEYS.FAQ_CACHE;
const FAQ_CACHE_TTL_MS = 5 * 60 * 1000;

const SupportPage = () => {
    const navigate = useNavigate();
    const { settings } = useSettings();
    const supportEmail = settings?.supportEmail || 'support@orangebasket.com';
    const supportPhone = settings?.supportPhone || '+919876543210';
    const [faqs, setFaqs] = useState([]);

    useEffect(() => {
        const fetchFaqs = async () => {
            const cached = getJSON(FAQ_CACHE_KEY, null, { storage: 'session' });
            if (cached && Array.isArray(cached.items)) {
                setFaqs(cached.items);
                return;
            }

            try {
                const response = await axiosInstance.get('/public/faqs', {
                    params: { category: 'Customer', status: 'published' }
                });
                const data = response.data?.result ?? response.data;
                const list = Array.isArray(data?.items) ? data.items : Array.isArray(data?.results) ? data.results : [];
                setFaqs(list);
                setJSON(
                    FAQ_CACHE_KEY,
                    { items: list },
                    { storage: 'session', ttlMs: FAQ_CACHE_TTL_MS },
                );
            } catch (error) {
                console.error('Error fetching FAQs:', error);
            }
        };

        fetchFaqs();
    }, []);

    return (
        <div className="min-h-screen bg-primary font-sans">
            <header className="sticky top-0 z-30 bg-primary px-3 pt-3 pb-6">
                <div className="max-w-2xl mx-auto flex items-center">
                    <button type="button" aria-label="Go back" onClick={() => navigate(-1)} className="p-1 rounded-full hover:bg-white/10 transition-colors">
                        <ChevronLeft size={22} className="text-white" />
                    </button>
                    <h1 className="flex-1 text-center text-[16px] font-bold text-white">Help &amp; Support</h1>
                    <span className="w-[30px]" />
                </div>
            </header>

            <div className="relative z-[31] -mt-3 min-h-screen rounded-t-3xl bg-[var(--home-tint-soft,#F6F9FF)] px-3 pt-3 pb-24">
                <div className="max-w-2xl mx-auto space-y-2.5">
                    <div className="flex items-center gap-3 rounded-2xl bg-gradient-to-r from-[#DCEAFF] to-[#F2F7FF] p-4">
                        <div className="h-12 w-12 shrink-0 rounded-full bg-primary flex items-center justify-center text-white shadow-md">
                            <Headphones size={24} />
                        </div>
                        <div>
                            <h2 className="text-[16px] font-bold text-slate-900">How can we help?</h2>
                            <p className="text-[12px] leading-snug text-slate-600">Call or email us, or check the answers below.</p>
                        </div>
                    </div>

                    <Group>
                        <Row icon={Phone} label="Call Us" sub={supportPhone} href={`tel:${supportPhone}`} />
                        <Row icon={Mail} label="Email Us" sub={supportEmail} href={`mailto:${supportEmail}`} />
                    </Group>

                    <h2 className="px-1 pt-1 text-[14px] font-bold text-slate-900">Frequently Asked Questions</h2>
                    {faqs.length > 0 ? (
                        <Group>
                            {faqs.map((faq) => (
                                <FAQItem key={faq._id} question={faq.question} answer={faq.answer} />
                            ))}
                        </Group>
                    ) : (
                        <div className="rounded-2xl bg-white px-4 py-5 text-center text-[13px] text-slate-400 shadow-sm border border-[var(--home-line,#D6E4FF)]/60">
                            No FAQs available right now.
                        </div>
                    )}

                    <h2 className="px-1 pt-1 text-[14px] font-bold text-slate-900">Legal</h2>
                    <Group>
                        <Row icon={FileText} label="Terms & Conditions" to="/terms" />
                        <Row icon={ShieldCheck} label="Privacy Policy" to="/privacy" />
                    </Group>
                </div>
            </div>
        </div>
    );
};

const Group = ({ children }) => (
    <div className="rounded-2xl bg-white px-3 shadow-sm border border-[var(--home-line,#D6E4FF)]/60 divide-y divide-slate-100">
        {children}
    </div>
);

const Row = ({ icon: Icon, label, sub, to, href }) => {
    const content = (
        <>
            <div className="h-9 w-9 shrink-0 rounded-xl bg-[var(--home-tint,#EAF2FF)] flex items-center justify-center text-primary">
                <Icon size={18} />
            </div>
            <div className="min-w-0 flex-1">
                <p className="text-[13px] font-bold text-slate-800">{label}</p>
                {sub && <p className="break-all text-[12px] font-medium text-slate-500">{sub}</p>}
            </div>
            <ChevronRight size={17} className="shrink-0 text-slate-400" />
        </>
    );
    const className = "flex items-center gap-3 py-2.5";

    return to
        ? <Link to={to} className={className}>{content}</Link>
        : <a href={href} className={className}>{content}</a>;
};

const FAQItem = ({ question, answer }) => {
    const [isOpen, setIsOpen] = useState(false);

    return (
        <div>
            <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setIsOpen(!isOpen)}
                className="w-full flex items-center gap-3 py-3 text-left"
            >
                <HelpCircle size={18} className="shrink-0 text-primary" />
                <span className="min-w-0 flex-1 break-words text-[13px] font-semibold text-slate-800">{question}</span>
                <ChevronDown size={17} className={`shrink-0 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
            </button>
            {isOpen && (
                <div className="mb-3 break-words rounded-xl bg-[var(--home-tint-soft,#F6F9FF)] px-3 py-2.5 text-[13px] leading-relaxed text-slate-600">
                    {answer}
                </div>
            )}
        </div>
    );
};

export default SupportPage;
