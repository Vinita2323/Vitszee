import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Home, LayoutGrid, ShoppingBag, ShoppingCart, User } from 'lucide-react';
import { useCart } from '../../context/CartContext';
import { cn } from '@/lib/utils';

const navItems = [
    { label: 'Home', icon: Home, path: '/' },
    { label: 'Category', icon: LayoutGrid, path: '/categories' },
    { label: 'Orders', icon: ShoppingBag, path: '/orders' },
    { label: 'Profile', icon: User, path: '/profile' },
];

const BottomNav = () => {
    const location = useLocation();
    const { cartCount } = useCart();
    const showCartButton = ['/', '/categories', '/orders'].includes(location.pathname);

    return (
        <nav
            className="fixed bottom-0 left-0 right-0 z-[500] bg-white border-t border-gray-100 flex items-stretch justify-around md:hidden shadow-[0_-8px_30px_rgba(0,0,0,0.06)] px-3 pt-0.5 pb-[max(0.25rem,env(safe-area-inset-bottom,0px))]"
            aria-label="Primary"
        >
            {navItems.map((item, index) => {
                const isActive = location.pathname === item.path ||
                    (item.path !== '/' && location.pathname.startsWith(item.path));

                return (
                    <React.Fragment key={item.path}>
                    {showCartButton && index === 2 && (
                        <Link
                            to="/checkout"
                            aria-label="Open cart"
                            className="relative -mt-5 mx-1 h-12 w-12 shrink-0 rounded-full bg-[var(--home-accent,#0F4FBD)] text-white border-4 border-white shadow-lg flex items-center justify-center active:scale-95 transition-transform"
                        >
                            <ShoppingCart size={20} />
                            {cartCount > 0 && (
                                <span className="absolute -top-1 -right-1 h-5 min-w-5 px-1 rounded-full bg-red-500 border-2 border-white text-[10px] font-bold flex items-center justify-center">
                                    {cartCount}
                                </span>
                            )}
                        </Link>
                    )}
                    <Link
                        to={item.path}
                        className="flex-1 flex flex-col items-center justify-center h-12 relative group transition-all"
                    >
                        {isActive && (
                            <div className="absolute inset-y-0.5 inset-x-1 bg-[var(--home-accent,#0F4FBD)]/5 rounded-[20px] -z-10 transition-opacity duration-300" />
                        )}

                        <div className="flex flex-col items-center justify-center relative">
                            <div
                                className={cn(
                                    "transition-transform duration-300",
                                    isActive ? "-translate-y-0.5 scale-110" : "translate-y-0 scale-100"
                                )}
                            >
                                <item.icon
                                    size={20}
                                    strokeWidth={isActive ? 2.5 : 2}
                                    className={cn(
                                        "transition-colors duration-300",
                                        isActive ? "text-[var(--home-accent,#0F4FBD)]" : "text-gray-400"
                                    )}
                                />
                            </div>

                            <span
                                className={cn(
                                    "text-[10px] font-bold tracking-tight mt-1 transition-all duration-300",
                                    isActive ? "text-[var(--home-accent,#0F4FBD)]" : "text-gray-400"
                                )}
                                style={{ transform: isActive ? "translateY(1px)" : "translateY(0)" }}
                            >
                                {item.label}
                            </span>
                        </div>

                        {/* Top Accent Line for Active State */}
                        {isActive && (
                            <div className="absolute -top-[1px] w-8 h-[3px] bg-[var(--home-accent,#0F4FBD)] rounded-full transition-opacity duration-300" />
                        )}
                    </Link>
                    </React.Fragment>
                );
            })}
        </nav>
    );
};

export default BottomNav;