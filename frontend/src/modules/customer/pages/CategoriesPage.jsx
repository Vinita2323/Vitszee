import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronLeft, Search, Sparkles } from 'lucide-react';
import { customerApi } from '../services/customerApi';
import { applyCloudinaryTransform, handleImageError, DEFAULT_CATEGORY_IMAGE } from '@/core/utils/imageUtils';
import { useBlueTheme } from '../utils/useBlueTheme';

const TINTS = ['bg-[#FDECEF]', 'bg-[#EAF2FF]', 'bg-[#FDEBF3]', 'bg-[#EAF1FF]', 'bg-[#EEF0FB]', 'bg-[#FFF2E2]', 'bg-[#E9F2FF]', 'bg-[#FFEDE6]'];

const GRID = 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3';

/** Banner decoration: a shopping bag with its handle drawn above the body. */
const Bag = ({ fill, handle, className }) => (
    <svg aria-hidden="true" viewBox="0 0 48 56" className={className}>
        <path d="M15 20V13a9 9 0 0 1 18 0v7" fill="none" stroke={handle} strokeWidth="3.5" strokeLinecap="round" />
        <path d="M6 18h36l4 34a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3z" fill={fill} />
    </svg>
);

const CategoriesPage = () => {
    const navigate = useNavigate();
    const [groups, setGroups] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    useBlueTheme();

    useEffect(() => {
        const fetchCategories = async () => {
            try {
                const res = await customerApi.getCategories({ tree: true });
                if (res.data.success) {
                    const tree = res.data.results || res.data.result || [];
                    setGroups(
                        tree
                            .filter((header) => (header.name || '').trim().toLowerCase() !== 'all' && header.status === 'active')
                            .map((header) => ({
                                title: header.name,
                                categories: (header.children || [])
                                    .filter((cat) => cat.status === 'active')
                                    .map((cat) => ({ id: cat._id, name: cat.name, image: cat.image || DEFAULT_CATEGORY_IMAGE })),
                            }))
                            .filter((group) => group.categories.length > 0)
                    );
                }
            } catch (error) {
                console.error('Error fetching categories:', error);
            } finally {
                setIsLoading(false);
            }
        };
        fetchCategories();
    }, []);

    let cardIndex = 0;

    return (
        <div className="min-h-screen bg-primary">
            <header className="sticky top-0 z-50 bg-primary px-3 pt-3 pb-6">
                <div className="max-w-[1280px] mx-auto flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            aria-label="Go back"
                            onClick={() => navigate(-1)}
                            className="p-1 hover:bg-white/10 rounded-full transition-colors">
                            <ChevronLeft size={22} className="text-white" />
                        </button>
                        <h1 className="text-[17px] font-bold text-white tracking-tight">Categories</h1>
                    </div>
                    <button
                        type="button"
                        aria-label="Search products"
                        onClick={() => navigate('/search')}
                        className="p-1.5 hover:bg-white/10 rounded-full transition-colors">
                        <Search size={20} className="text-white" />
                    </button>
                </div>
            </header>

            <div className="relative z-[51] -mt-3 min-h-screen rounded-t-3xl bg-[var(--home-tint-soft,#F6F9FF)]">
                <div className="max-w-[1280px] mx-auto px-3 pt-3 pb-8">
                    <div className="relative mb-4 overflow-hidden rounded-2xl bg-gradient-to-r from-[#DCEAFF] to-[#B9D4FF] px-4 py-4">
                        <h2 className="text-[16px] font-bold text-[var(--home-ink,#0F1E3D)]">Explore All Categories</h2>
                        <p className="mt-0.5 max-w-[190px] text-[12px] leading-snug text-slate-600">Shop from a wide range of products</p>
                        <Bag fill="#FFC933" handle="#D99A00" className="absolute right-12 top-2 h-16 w-14 rotate-[-6deg]" />
                        <Bag fill="#2F7BF0" handle="#1451B8" className="absolute right-3 bottom-1 h-14 w-12 rotate-[7deg]" />
                        <Sparkles aria-hidden="true" className="absolute right-28 top-3 h-4 w-4 text-[#F5B301]" />
                    </div>

                    {isLoading && (
                        <div className={GRID}>
                            {Array.from({ length: 6 }).map((_, i) => (
                                <div key={i} className="h-32 rounded-2xl bg-slate-100 animate-pulse" />
                            ))}
                        </div>
                    )}

                    {!isLoading && groups.length === 0 && (
                        <p className="py-12 text-center text-sm text-slate-500">No categories available right now.</p>
                    )}

                    {groups.map((group) => (
                        <section key={group.title} className="mb-5">
                            <h2 className="mb-2 px-1 text-[15px] font-bold text-[var(--home-ink,#0F1E3D)]">{group.title}</h2>
                            <div className={GRID}>
                                {group.categories.map((category) => {
                                    const tint = TINTS[cardIndex++ % TINTS.length];
                                    return (
                                        <Link
                                            key={category.id}
                                            to={`/category/${category.id}`}
                                            className={`${tint} flex flex-col overflow-hidden rounded-2xl shadow-sm active:scale-95 transition-transform`}>
                                            <div className="aspect-[16/10] w-full overflow-hidden">
                                                <img
                                                    src={applyCloudinaryTransform(category.image, 'f_auto,q_auto,w_400')}
                                                    alt=""
                                                    loading="lazy"
                                                    onError={(e) => handleImageError(e, DEFAULT_CATEGORY_IMAGE)}
                                                    className="h-full w-full object-cover mix-blend-multiply"
                                                />
                                            </div>
                                            <span className="flex min-h-[36px] items-center justify-center px-2 py-1 text-center text-[12px] font-bold leading-tight text-[var(--home-ink,#0F1E3D)]">
                                                {category.name}
                                            </span>
                                        </Link>
                                    );
                                })}
                            </div>
                        </section>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default CategoriesPage;
