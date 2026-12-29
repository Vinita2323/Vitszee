import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import Card from "@shared/components/ui/Card";
import Badge from "@shared/components/ui/Badge";
import Modal from "@shared/components/ui/Modal";
import { sellerApi } from "../services/sellerApi";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  HiOutlineArrowLeft,
  HiOutlineArrowPath,
  HiOutlineCube,
  HiOutlinePencilSquare,
  HiOutlineTrash,
  HiOutlineTag,
  HiOutlineBanknotes,
  HiOutlineArchiveBox,
  HiOutlineSwatch,
  HiOutlineMapPin,
  HiOutlineExclamationTriangle,
  HiOutlineClock,
  HiOutlineCheckCircle,
  HiOutlineXCircle,
} from "react-icons/hi2";

const FALLBACK_IMAGE =
  "https://images.unsplash.com/photo-1550989460-0adf9ea622e2?auto=format&fit=crop&q=80&w=600&h=600";

const formatCurrency = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return "—";
  return `₹${num.toLocaleString("en-IN")}`;
};

const formatDate = (value) => {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
};

const formatDateTime = (value) => {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const ProductDetails = () => {
  const { id } = useParams();
  const navigate = useNavigate();

  const [product, setProduct] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedImage, setSelectedImage] = useState("");
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const fetchProduct = useCallback(async () => {
    if (!id) return;
    setIsLoading(true);
    setError("");
    try {
      const res = await sellerApi.getProductById(id);
      const data = res?.data?.result;
      if (res?.data?.success && data) {
        setProduct(data);
        setSelectedImage(
          data.mainImage || data.galleryImages?.[0] || data.image || FALLBACK_IMAGE
        );
      } else {
        setError(res?.data?.message || "Product not found");
      }
    } catch (err) {
      const message =
        err?.response?.data?.message || "Failed to load product details";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchProduct();
  }, [fetchProduct]);

  const images = useMemo(() => {
    if (!product) return [];
    const list = [
      product.mainImage || product.image,
      ...(Array.isArray(product.galleryImages) ? product.galleryImages : []),
    ].filter(Boolean);
    return [...new Set(list)];
  }, [product]);

  const approvalStatus = String(product?.approvalStatus || "approved")
    .trim()
    .toLowerCase();

  const lowStockThreshold = useMemo(() => {
    const parsed = Number(product?.lowStockAlert);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 5;
  }, [product]);

  const stockInfo = useMemo(() => {
    const stock = Number(product?.stock ?? 0);
    if (stock <= 0) return { label: "Out of Stock", variant: "error" };
    if (stock <= lowStockThreshold) return { label: "Low Stock", variant: "warning" };
    return { label: "In Stock", variant: "success" };
  }, [product, lowStockThreshold]);

  const discountPercent = useMemo(() => {
    const mrp = Number(product?.price || 0);
    const sale = Number(product?.salePrice || 0);
    if (mrp > 0 && sale > 0 && sale < mrp) {
      return Math.round(((mrp - sale) / mrp) * 100);
    }
    return 0;
  }, [product]);

  const handleConfirmDelete = async () => {
    if (!product) return;
    setIsDeleting(true);
    try {
      await sellerApi.deleteProduct(product._id || product.id || id);
      toast.success("Product deleted successfully");
      setIsDeleteModalOpen(false);
      navigate("/seller/products", { replace: true });
    } catch (err) {
      toast.error(err?.response?.data?.message || "Failed to delete product");
    } finally {
      setIsDeleting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 pb-16">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-slate-200 animate-pulse" />
          <div className="space-y-2">
            <div className="h-6 w-64 rounded bg-slate-200 animate-pulse" />
            <div className="h-4 w-40 rounded bg-slate-100 animate-pulse" />
          </div>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 h-96 rounded-2xl bg-slate-100 animate-pulse" />
          <div className="lg:col-span-7 space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              {[...Array(4)].map((_, i) => (
                <div key={i} className="h-24 rounded-2xl bg-slate-100 animate-pulse" />
              ))}
            </div>
            <div className="h-64 rounded-2xl bg-slate-100 animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !product) {
    return (
      <div className="space-y-6 pb-16">
        <button
          onClick={() => navigate("/seller/products")}
          className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900 transition-colors"
        >
          <HiOutlineArrowLeft className="h-4 w-4" />
          Back to Products
        </button>
        <Card className="p-10 text-center max-w-lg mx-auto">
          <div className="h-14 w-14 mx-auto rounded-full bg-rose-50 text-rose-500 flex items-center justify-center mb-4">
            <HiOutlineCube className="h-7 w-7" />
          </div>
          <h2 className="text-lg font-bold text-slate-900">
            Unable to load product
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            {error || "This product could not be found."}
          </p>
          <div className="flex items-center justify-center gap-3 mt-6">
            <button
              onClick={fetchProduct}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
            >
              <HiOutlineArrowPath className="h-4 w-4" />
              Retry
            </button>
            <button
              onClick={() => navigate("/seller/products")}
              className="px-4 py-2 rounded-lg bg-[#1A8CFF] text-white text-sm font-semibold hover:bg-[#1177db] transition-colors"
            >
              Go to Product List
            </button>
          </div>
        </Card>
      </div>
    );
  }

  const productId = product._id || product.id || id;
  const variants = Array.isArray(product.variants) ? product.variants : [];
  const loc = product.locationRestriction || {};
  const hasCustomLocation = Boolean(
    loc.isCustom &&
      (loc.serviceRadius ||
        (Array.isArray(loc.cities) && loc.cities.length > 0) ||
        (Array.isArray(loc.pincodes) && loc.pincodes.length > 0))
  );

  return (
    <div className="space-y-6 pb-16">
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <button
            onClick={() => navigate("/seller/products")}
            className="mt-0.5 p-2.5 bg-white ring-1 ring-slate-200 rounded-xl hover:bg-slate-50 transition-all shadow-sm shrink-0"
            title="Back to Products"
            aria-label="Back to Products"
          >
            <HiOutlineArrowLeft className="h-5 w-5 text-slate-600" />
          </button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl md:text-2xl font-bold text-slate-900 break-words">
                {product.name}
              </h1>
              <Badge
                variant={product.status === "active" ? "success" : "gray"}
                className="text-[10px] px-2 py-0.5 uppercase tracking-wider"
              >
                {product.status === "active" ? "Active" : "Inactive"}
              </Badge>
              {approvalStatus === "pending" && (
                <Badge variant="warning" className="text-[10px] px-2 py-0.5">
                  Pending Approval
                </Badge>
              )}
              {approvalStatus === "rejected" && (
                <Badge variant="error" className="text-[10px] px-2 py-0.5">
                  Rejected
                </Badge>
              )}
              {approvalStatus === "approved" && (
                <Badge variant="success" className="text-[10px] px-2 py-0.5">
                  Approved
                </Badge>
              )}
            </div>
            <p className="text-xs md:text-sm text-slate-500 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                Product Code:{" "}
                <span className="font-mono font-semibold text-slate-700">
                  {product.sku || "—"}
                </span>
              </span>
              {product.createdAt && (
                <span className="text-slate-400">
                  • Added {formatDate(product.createdAt)}
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            onClick={() => navigate(`/seller/products?edit=${productId}`)}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#1A8CFF] text-white rounded-xl text-xs font-bold hover:bg-[#1177db] transition-colors shadow-sm"
          >
            <HiOutlinePencilSquare className="h-4 w-4" />
            Edit Product
          </button>
          <button
            onClick={() => setIsDeleteModalOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-white ring-1 ring-rose-200 text-rose-600 rounded-xl text-xs font-bold hover:bg-rose-50 transition-colors"
          >
            <HiOutlineTrash className="h-4 w-4" />
            Delete
          </button>
        </div>
      </div>

      {/* Moderation Notice Banner */}
      {approvalStatus === "pending" && (
        <div className="flex items-start gap-3 p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800">
          <HiOutlineClock className="h-5 w-5 shrink-0 mt-0.5" />
          <div className="text-sm">
            <p className="font-semibold">Awaiting admin approval</p>
            <p className="text-xs text-amber-700 mt-0.5">
              This product is currently hidden from customers until it is approved by an admin.
            </p>
          </div>
        </div>
      )}
      {approvalStatus === "rejected" && (
        <div className="flex items-start gap-3 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800">
          <HiOutlineExclamationTriangle className="h-5 w-5 shrink-0 mt-0.5" />
          <div className="text-sm">
            <p className="font-semibold">Rejected by admin</p>
            <p className="text-xs text-rose-700 mt-0.5">
              {product.approvalNote ||
                "Please update the product details and resubmit for approval."}
            </p>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Product Images */}
        <div className="lg:col-span-5">
          <Card className="p-4" contentClassName="p-0">
            <div className="aspect-square w-full rounded-xl overflow-hidden bg-slate-50 ring-1 ring-slate-100 flex items-center justify-center">
              <img
                src={selectedImage || FALLBACK_IMAGE}
                alt={product.name}
                className="h-full w-full object-contain"
              />
            </div>

            {images.length > 1 && (
              <div className="mt-4 flex gap-2.5 overflow-x-auto pb-1">
                {images.map((img, idx) => (
                  <button
                    key={`${img}-${idx}`}
                    type="button"
                    onClick={() => setSelectedImage(img)}
                    className={cn(
                      "h-16 w-16 rounded-lg overflow-hidden shrink-0 border-2 transition-all bg-slate-50",
                      selectedImage === img
                        ? "border-[#1A8CFF] ring-2 ring-[#1A8CFF]/20"
                        : "border-slate-200 hover:border-slate-300"
                    )}
                  >
                    <img
                      src={img}
                      alt={`${product.name} view ${idx + 1}`}
                      className="h-full w-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}
          </Card>
        </div>

        {/* Right: Metrics & Details */}
        <div className="lg:col-span-7 space-y-6">
          {/* Quick Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
            <Card className="p-0" contentClassName="p-4">
              <div className="flex items-center gap-2 text-slate-400 text-[10px] font-bold uppercase tracking-wider">
                <HiOutlineTag className="h-4 w-4 text-slate-400" />
                MRP
              </div>
              <p className="text-xl font-extrabold text-slate-900 mt-1.5">
                {formatCurrency(product.price)}
              </p>
            </Card>

            <Card className="p-0" contentClassName="p-4">
              <div className="flex items-center gap-2 text-slate-400 text-[10px] font-bold uppercase tracking-wider">
                <HiOutlineBanknotes className="h-4 w-4 text-[#1A8CFF]" />
                Sale Price
              </div>
              <div className="flex items-baseline gap-1.5 mt-1.5 flex-wrap">
                <p className="text-xl font-extrabold text-slate-900">
                  {Number(product.salePrice) > 0
                    ? formatCurrency(product.salePrice)
                    : "—"}
                </p>
                {discountPercent > 0 && (
                  <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                    {discountPercent}% off
                  </span>
                )}
              </div>
            </Card>

            <Card className="p-0" contentClassName="p-4">
              <div className="flex items-center gap-2 text-slate-400 text-[10px] font-bold uppercase tracking-wider">
                <HiOutlineArchiveBox className="h-4 w-4 text-slate-400" />
                Stock
              </div>
              <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                <p className="text-xl font-extrabold text-slate-900">
                  {Number(product.stock ?? 0)}
                </p>
                <Badge
                  variant={stockInfo.variant}
                  className="text-[9px] px-1.5 py-0.5"
                >
                  {stockInfo.label}
                </Badge>
              </div>
            </Card>

            <Card className="p-0" contentClassName="p-4">
              <div className="flex items-center gap-2 text-slate-400 text-[10px] font-bold uppercase tracking-wider">
                <HiOutlineSwatch className="h-4 w-4 text-slate-400" />
                Variants
              </div>
              <p className="text-xl font-extrabold text-slate-900 mt-1.5">
                {variants.length}
              </p>
            </Card>
          </div>

          {/* Product Info */}
          <Card title="Product Information">
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 text-sm">
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Header
                </dt>
                <dd className="mt-1">
                  <span className="inline-flex text-xs font-semibold text-slate-800 uppercase bg-slate-100 px-2.5 py-1 rounded-full">
                    {product.headerId?.name || "N/A"}
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Category
                </dt>
                <dd className="mt-1 font-medium text-slate-900">
                  {product.categoryId?.name || "N/A"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Product Code (SKU)
                </dt>
                <dd className="mt-1 font-mono text-xs font-semibold text-slate-800 break-all">
                  {product.sku || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Slug
                </dt>
                <dd className="mt-1 font-mono text-xs text-slate-600 break-all">
                  {product.slug || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Brand
                </dt>
                <dd className="mt-1 font-medium text-slate-900">
                  {product.brand || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Weight / Unit
                </dt>
                <dd className="mt-1 font-medium text-slate-900">
                  {product.weight || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Low Stock Alert
                </dt>
                <dd className="mt-1 font-medium text-slate-900">
                  {lowStockThreshold} units
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Featured
                </dt>
                <dd className="mt-1">
                  <Badge
                    variant={product.isFeatured ? "info" : "gray"}
                    className="text-[10px] px-2 py-0.5"
                  >
                    {product.isFeatured ? "Yes" : "No"}
                  </Badge>
                </dd>
              </div>
            </dl>
          </Card>

          {/* Description */}
          <Card title="Description">
            {product.description ? (
              <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                {product.description}
              </p>
            ) : (
              <p className="text-sm text-slate-400 italic">
                No description provided for this product.
              </p>
            )}
          </Card>

          {/* Approval & Location */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <Card title="Approval Status">
              <div className="space-y-3 text-sm">
                <div className="flex items-center gap-2">
                  {approvalStatus === "approved" && (
                    <HiOutlineCheckCircle className="h-5 w-5 text-emerald-500" />
                  )}
                  {approvalStatus === "pending" && (
                    <HiOutlineClock className="h-5 w-5 text-amber-500" />
                  )}
                  {approvalStatus === "rejected" && (
                    <HiOutlineXCircle className="h-5 w-5 text-rose-500" />
                  )}
                  <span className="font-semibold capitalize text-slate-900">
                    {approvalStatus}
                  </span>
                </div>
                {product.approvalRequestedAt && (
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Submitted On
                    </p>
                    <p className="text-xs font-medium text-slate-700 mt-0.5">
                      {formatDateTime(product.approvalRequestedAt)}
                    </p>
                  </div>
                )}
                {product.approvalReviewedAt && (
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Reviewed On
                    </p>
                    <p className="text-xs font-medium text-slate-700 mt-0.5">
                      {formatDateTime(product.approvalReviewedAt)}
                    </p>
                  </div>
                )}
                {product.approvalNote && (
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Admin Note
                    </p>
                    <p className="text-xs text-slate-700 mt-0.5">
                      {product.approvalNote}
                    </p>
                  </div>
                )}
              </div>
            </Card>

            <Card title="Delivery & Location">
              <div className="space-y-3 text-sm">
                <div className="flex items-start gap-2 text-slate-700">
                  <HiOutlineMapPin className="h-4 w-4 text-[#1A8CFF] shrink-0 mt-0.5" />
                  {hasCustomLocation ? (
                    <div className="space-y-2 text-xs">
                      {loc.serviceRadius && (
                        <p>
                          <span className="font-semibold text-slate-900">
                            Service Radius:
                          </span>{" "}
                          {loc.serviceRadius} km
                        </p>
                      )}
                      {Array.isArray(loc.cities) && loc.cities.length > 0 && (
                        <p>
                          <span className="font-semibold text-slate-900">
                            Cities:
                          </span>{" "}
                          {loc.cities.join(", ")}
                        </p>
                      )}
                      {Array.isArray(loc.pincodes) && loc.pincodes.length > 0 && (
                        <p>
                          <span className="font-semibold text-slate-900">
                            Pincodes:
                          </span>{" "}
                          {loc.pincodes.join(", ")}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-600">
                      Uses default store delivery settings.
                    </p>
                  )}
                </div>
              </div>
            </Card>
          </div>
        </div>
      </div>

      {/* Variants Table */}
      <Card
        title="Product Variants"
        subtitle={`${variants.length} variant${variants.length === 1 ? "" : "s"} configured`}
        contentClassName="p-0"
      >
        {variants.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/60 border-b border-slate-100">
                  <th className="px-6 py-3 text-[10px] font-semibold text-slate-600 uppercase tracking-wider">
                    Variant
                  </th>
                  <th className="px-6 py-3 text-[10px] font-semibold text-slate-600 uppercase tracking-wider">
                    SKU
                  </th>
                  <th className="px-6 py-3 text-center text-[10px] font-semibold text-slate-600 uppercase tracking-wider">
                    MRP
                  </th>
                  <th className="px-6 py-3 text-center text-[10px] font-semibold text-slate-600 uppercase tracking-wider">
                    Sale Price
                  </th>
                  <th className="px-6 py-3 text-right text-[10px] font-semibold text-slate-600 uppercase tracking-wider">
                    Stock
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {variants.map((v, idx) => {
                  const vStock = Number(v.stock ?? 0);
                  const vVariant =
                    vStock <= 0
                      ? "error"
                      : vStock <= lowStockThreshold
                      ? "warning"
                      : "success";
                  return (
                    <tr
                      key={v._id || `${v.sku || v.name}-${idx}`}
                      className="hover:bg-slate-50/50 transition-colors"
                    >
                      <td className="px-6 py-4">
                        <p className="text-sm font-semibold text-slate-900">
                          {v.name || `Variant ${idx + 1}`}
                        </p>
                      </td>
                      <td className="px-6 py-4">
                        <span className="text-xs font-mono font-semibold text-slate-600 bg-slate-100 px-2 py-1 rounded-md">
                          {v.sku || "—"}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-center text-sm font-medium text-slate-800">
                        {formatCurrency(v.price)}
                      </td>
                      <td className="px-6 py-4 text-center text-sm font-semibold text-slate-900">
                        {Number(v.salePrice) > 0
                          ? formatCurrency(v.salePrice)
                          : "—"}
                      </td>
                      <td className="px-6 py-4 text-right">
                        <Badge
                          variant={vVariant}
                          className="text-[10px] px-2 py-0.5 uppercase tracking-wide"
                        >
                          {vStock <= 0 ? "Out of Stock" : `${vStock} units`}
                        </Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-8 text-center text-sm text-slate-400 italic">
            No variants configured for this product.
          </div>
        )}
      </Card>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={isDeleteModalOpen}
        onClose={() => !isDeleting && setIsDeleteModalOpen(false)}
        title="Confirm Deletion"
        size="sm"
        footer={
          <div className="flex gap-3 justify-end w-full">
            <button
              onClick={() => setIsDeleteModalOpen(false)}
              disabled={isDeleting}
              className="px-4 py-2 text-sm font-semibold text-slate-600 hover:text-slate-800 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={handleConfirmDelete}
              disabled={isDeleting}
              className="px-6 py-2.5 bg-rose-600 text-white rounded-xl text-sm font-semibold shadow-sm hover:bg-rose-700 transition-all active:scale-95 disabled:opacity-60"
            >
              {isDeleting ? "Deleting..." : "Delete product"}
            </button>
          </div>
        }
      >
        <div className="px-6 py-6 flex flex-col items-center text-center space-y-4">
          <div className="h-16 w-16 bg-rose-50 rounded-full flex items-center justify-center text-rose-500">
            <HiOutlineTrash className="h-8 w-8" />
          </div>
          <div className="space-y-2 max-w-md">
            <h4 className="text-lg font-semibold text-slate-900">
              Delete this product?
            </h4>
            <p className="text-sm text-slate-600 leading-relaxed">
              This action cannot be undone. This will permanently remove{" "}
              <span className="font-semibold text-slate-900">
                {product.name}
              </span>{" "}
              from your catalog.
            </p>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default ProductDetails;
