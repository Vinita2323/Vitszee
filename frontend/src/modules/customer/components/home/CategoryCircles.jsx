import React from "react";
import { cn } from "@/lib/utils";
import { applyCloudinaryTransform } from "@/core/utils/imageUtils";

const TINTS = ["bg-[#EAF2FF]", "bg-[#FFF3E6]", "bg-[#FDECEF]", "bg-[#EEF1FF]", "bg-[#E9F4FF]"];

/** Phone-only row of the header categories; tapping one filters the home page. */
const CategoryCircles = ({ categories = [], activeId, onSelect }) => (
  <div className="md:hidden flex gap-2 overflow-x-auto no-scrollbar px-3 pt-0.5">
    {categories.map((cat, index) => {
      const id = cat._id || cat.id;
      const isActive = id === activeId;
      const Icon = cat.icon;
      return (
        <button
          key={id}
          type="button"
          onClick={() => onSelect(cat)}
          className="flex w-[56px] shrink-0 flex-col items-center gap-1 active:scale-95 transition-transform">
          <span
            className={cn(
              "flex h-[46px] w-[46px] items-center justify-center overflow-hidden rounded-full border-2",
              TINTS[index % TINTS.length],
              isActive ? "border-[var(--home-accent,#0F4FBD)]" : "border-transparent",
            )}>
            {cat.image ? (
              <img
                src={applyCloudinaryTransform(cat.image, "f_auto,q_auto,w_150")}
                alt=""
                loading="lazy"
                className="h-full w-full object-cover"
              />
            ) : (
              Icon && <Icon sx={{ fontSize: 21, color: "var(--home-accent,#0F4FBD)" }} />
            )}
          </span>
          <span
            className={cn(
              "w-full text-center text-[10px] leading-tight line-clamp-2",
              isActive ? "font-bold text-[var(--home-accent,#0F4FBD)]" : "font-medium text-[var(--home-ink,#0F1E3D)]",
            )}>
            {cat.name}
          </span>
        </button>
      );
    })}
  </div>
);

export default React.memo(CategoryCircles);
