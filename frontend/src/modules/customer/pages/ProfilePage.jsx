import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
    User, MapPin, ShoppingBag, ChevronRight, LogOut, Heart, Headphones,
    Bell, Users, Settings, Gift, Trash2, Info, ShieldCheck
} from 'lucide-react';
import { useAuth } from '@core/context/AuthContext';
import { useSettings } from '@core/context/SettingsContext';
import { customerApi } from '../services/customerApi';
import { useBlueTheme } from '../utils/useBlueTheme';
import { toast } from 'sonner';

const ProfilePage = () => {
    useBlueTheme();
    const { user, logout } = useAuth();
    const { settings } = useSettings();
    const appName = settings?.appName || 'App';
    const [deleting, setDeleting] = useState(false);

    const handleDeleteAccount = async () => {
        const confirmed = window.confirm(
            'Delete your account permanently? This cannot be undone. Your orders will be retained for records, but you will be signed out and cannot log in with this account again.',
        );
        if (!confirmed) return;

        setDeleting(true);
        try {
            await customerApi.deleteAccount();
            toast.success('Account deleted');
            await logout();
        } catch (error) {
            const message =
                error?.response?.data?.message ||
                error?.message ||
                'Failed to delete account';
            toast.error(message);
            setDeleting(false);
        }
    };

    return (
        <div className="min-h-screen bg-primary font-sans">
            <header className="relative overflow-hidden bg-primary px-4 pt-4 pb-8 text-white">
                <svg aria-hidden="true" viewBox="0 0 400 160" preserveAspectRatio="xMaxYMid slice" className="absolute inset-0 h-full w-full">
                    <path d="M0 0H190C150 45 90 40 0 85Z" fill="#fff" opacity="0.07" />
                    <path d="M400 62C370 62 350 80 350 112C380 112 400 94 400 62Z" fill="#fff" opacity="0.18" />
                    <path d="M352 160C352 130 332 112 302 112C302 142 322 160 352 160Z" fill="#fff" opacity="0.14" />
                    <path d="M356 160C358 135 375 122 400 122C400 145 382 160 356 160Z" fill="#fff" opacity="0.22" />
                </svg>

                <div className="relative max-w-2xl mx-auto">
                    <div className="flex justify-end">
                        <Link to="/settings" aria-label="Settings" className="p-1 rounded-full hover:bg-white/10 transition-colors">
                            <Settings size={21} />
                        </Link>
                    </div>
                    <div className="flex items-center gap-3.5">
                        <div className="h-[68px] w-[68px] shrink-0 overflow-hidden rounded-full bg-white flex items-center justify-center text-primary shadow-md">
                            {user?.avatar
                                ? <img src={user.avatar} alt="" className="h-full w-full object-cover" />
                                : <User size={36} className="fill-current" />}
                        </div>
                        <div className="min-w-0">
                            <h1 className="text-[20px] font-bold leading-tight truncate">Hi, {user?.name || 'Customer'}!</h1>
                            <p className="text-[13px] text-white/85 font-medium mt-0.5">Welcome back 👋</p>
                        </div>
                    </div>
                </div>
            </header>

            <div className="relative z-10 -mt-3 min-h-screen rounded-t-3xl bg-[var(--home-tint-soft,#F6F9FF)] px-3 pt-3 pb-24">
                <div className="max-w-2xl mx-auto space-y-2.5">
                    <Link to="/profile/edit" className="flex items-center gap-3 rounded-2xl bg-white p-3 shadow-sm border border-[var(--home-line,#D6E4FF)]/60">
                        <div className="h-11 w-11 shrink-0 rounded-full bg-[var(--home-tint,#EAF2FF)] flex items-center justify-center text-primary">
                            <User size={22} className="fill-current" />
                        </div>
                        <div className="flex-1 min-w-0">
                            <p className="text-[14px] font-bold text-slate-900">My Account</p>
                            <p className="text-[12px] text-slate-500 font-medium">View &amp; edit profile</p>
                        </div>
                        <ChevronRight size={18} className="text-slate-500" />
                    </Link>

                    <MenuGroup>
                        <MenuItem icon={ShoppingBag} label="My Orders" path="/orders" />
                        <MenuItem icon={MapPin} label="My Addresses" path="/addresses" />
                        {/* Wallet temporarily disabled
                        <MenuItem icon={Wallet} label="My Wallet" rightText={`₹${user?.walletBalance || 0}`} path="/wallet" />
                        */}
                        <MenuItem icon={Heart} label="My Wishlist" path="/wishlist" />
                        <MenuItem icon={Gift} label="Rewards & Offers" path="/rewards" />
                        <MenuItem icon={Users} label="Refer & Earn" />
                    </MenuGroup>

                    <MenuGroup>
                        <MenuItem icon={Bell} label="Notifications" />
                        <MenuItem icon={Headphones} label="Help & Support" path="/support" />
                        <MenuItem icon={Info} label={`About ${appName}`} path="/about" />
                        <MenuItem icon={ShieldCheck} label="Privacy Policy" path="/privacy" />
                    </MenuGroup>

                    <button
                        type="button"
                        onClick={logout}
                        className="w-full flex items-center justify-center gap-2 rounded-2xl bg-red-100/70 py-3 text-[14px] font-bold text-red-600 hover:bg-red-100 transition-colors"
                    >
                        <LogOut size={18} />
                        Logout
                    </button>

                    <button
                        type="button"
                        onClick={handleDeleteAccount}
                        disabled={deleting}
                        className="w-full flex items-center justify-center gap-1.5 py-1.5 text-[12px] font-semibold text-slate-400 hover:text-red-500 transition-colors"
                    >
                        <Trash2 size={13} />
                        {deleting ? 'Deleting…' : 'Delete Account'}
                    </button>

                    <p className="text-center text-[11px] text-slate-400 font-medium">Version 2.4.0 - {appName}</p>
                </div>
            </div>
        </div>
    );
};

const MenuGroup = ({ children }) => (
    <div className="rounded-2xl bg-white px-3 shadow-sm border border-[var(--home-line,#D6E4FF)]/60 divide-y divide-slate-100">
        {children}
    </div>
);

const MenuItem = ({ icon: Icon, label, path }) => {
    const content = (
        <div className="flex items-center gap-3.5 py-3 cursor-pointer">
            <Icon size={20} className="shrink-0 text-primary" />
            <span className="flex-1 text-[13px] font-semibold text-slate-800">{label}</span>
            <ChevronRight size={17} className="text-slate-400" />
        </div>
    );

    return path ? <Link to={path} className="block">{content}</Link> : content;
};

export default ProfilePage;
