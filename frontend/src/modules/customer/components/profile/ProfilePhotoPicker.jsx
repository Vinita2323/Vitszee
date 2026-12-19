import React, { useEffect, useRef, useState } from 'react';
import { User, Camera, Image as ImageIcon, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import axiosInstance from '@core/api/axios';
import { useAuth } from '@core/context/AuthContext';
import { customerApi } from '../../services/customerApi';
import AppZetoBridge from '../../../../lib/appZetoBridge';

const MAX_SIDE = 800;

/** Shrinks the picture so phone photos upload quickly and stay under the server limit. */
const toSmallJpeg = (file) =>
    new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            URL.revokeObjectURL(url);
            canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not read this image'))), 'image/jpeg', 0.85);
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('Could not read this image'));
        };
        img.src = url;
    });

/** Computers have no camera app behind a file input, so they need a live preview. */
const needsWebcamPreview = () =>
    window.matchMedia?.('(pointer: fine)').matches && !!navigator.mediaDevices?.getUserMedia;

const ProfilePhotoPicker = () => {
    const { user, refreshUser } = useAuth();
    const [menuOpen, setMenuOpen] = useState(false);
    const [webcamOpen, setWebcamOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const cameraInput = useRef(null);
    const galleryInput = useRef(null);
    const videoRef = useRef(null);

    const saveAvatar = async (avatar) => {
        const res = await customerApi.updateProfile({ avatar });
        // An older server ignores the field and still reports success.
        if ((res.data?.result?.avatar || '') !== avatar) {
            throw new Error('The server needs to be updated before photos can be saved');
        }
        await refreshUser();
    };

    const upload = async (file) => {
        if (!file) return;
        if (file.type && !file.type.startsWith('image/')) {
            toast.error('Please choose an image');
            return;
        }
        setBusy(true);
        try {
            const form = new FormData();
            form.append('file', await toSmallJpeg(file), 'profile.jpg');
            const res = await axiosInstance.post('/media/upload', form, {
                headers: { 'Content-Type': 'multipart/form-data' },
            });
            const url = res.data?.result?.url;
            if (!url) throw new Error('Upload failed');
            await saveAvatar(url);
            toast.success('Photo updated');
        } catch (error) {
            toast.error(error.response?.data?.message || error.message || 'Upload failed');
        } finally {
            setBusy(false);
        }
    };

    const removePhoto = async () => {
        setMenuOpen(false);
        setBusy(true);
        try {
            await saveAvatar('');
            toast.success('Photo removed');
        } catch (error) {
            toast.error(error.response?.data?.message || error.message || 'Could not remove photo');
        } finally {
            setBusy(false);
        }
    };

    const onFileChange = (e) => {
        const file = e.target.files?.[0];
        e.target.value = ''; // lets the same file be picked again
        upload(file);
    };

    const takePhoto = () => {
        setMenuOpen(false);
        if (AppZetoBridge.isFlutterApp()) {
            // The mobile app opens its own camera and sends the picture back as base64.
            const previous = window.onFlutterResponse;
            window.onFlutterResponse = async (response) => {
                if (response?.type !== 'camera_response') {
                    previous?.(response);
                    return;
                }
                window.onFlutterResponse = previous;
                if (!response.data) return;
                const base64 = String(response.data).replace(/^data:[^,]+,/, '');
                const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
                upload(new Blob([bytes], { type: 'image/jpeg' }));
            };
            AppZetoBridge.send('open_camera');
        } else if (needsWebcamPreview()) {
            setWebcamOpen(true);
        } else {
            cameraInput.current?.click();
        }
    };

    useEffect(() => {
        if (!webcamOpen) return undefined;
        let stream;
        let closed = false;
        navigator.mediaDevices
            .getUserMedia({ video: { facingMode: 'user' }, audio: false })
            .then((s) => {
                if (closed) {
                    s.getTracks().forEach((track) => track.stop());
                    return;
                }
                stream = s;
                if (videoRef.current) videoRef.current.srcObject = s;
            })
            .catch(() => {
                toast.error('Camera is blocked or not available. Allow camera access, or choose from gallery.');
                setWebcamOpen(false);
            });
        return () => {
            closed = true;
            stream?.getTracks().forEach((track) => track.stop());
        };
    }, [webcamOpen]);

    const capture = () => {
        const video = videoRef.current;
        if (!video?.videoWidth) return;
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d').drawImage(video, 0, 0);
        setWebcamOpen(false);
        canvas.toBlob((blob) => upload(blob), 'image/jpeg', 0.9);
    };

    const option = "flex w-full items-center gap-3 px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50";

    return (
        <div className="flex flex-col items-center mb-8">
            <div className="relative">
                <div className="h-28 w-28 rounded-full bg-[#EAF2FF] border-4 border-white shadow-md flex items-center justify-center overflow-hidden">
                    {user?.avatar
                        ? <img src={user.avatar} alt="Profile" className="h-full w-full object-cover" />
                        : <User size={48} className="text-primary/50" />}
                    {busy && (
                        <div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40">
                            <div className="h-7 w-7 border-2 border-white border-t-transparent rounded-full animate-spin" />
                        </div>
                    )}
                </div>
                <button
                    type="button"
                    aria-label="Change photo"
                    disabled={busy}
                    onClick={() => setMenuOpen((open) => !open)}
                    className="absolute bottom-0 right-0 p-2 bg-primary text-white rounded-full border-2 border-white shadow-sm disabled:opacity-50"
                >
                    <Camera size={18} />
                </button>
            </div>

            <button type="button" disabled={busy} onClick={() => setMenuOpen((open) => !open)} className="mt-3 text-sm font-bold text-primary">
                {busy ? 'Uploading…' : 'Change Photo'}
            </button>

            {menuOpen && (
                <div className="mt-2 w-60 overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-lg divide-y divide-slate-100">
                    <button type="button" onClick={takePhoto} className={option}>
                        <Camera size={18} className="text-primary" /> Take photo
                    </button>
                    <button type="button" onClick={() => { setMenuOpen(false); galleryInput.current?.click(); }} className={option}>
                        <ImageIcon size={18} className="text-primary" /> Choose from gallery
                    </button>
                    {user?.avatar && (
                        <button type="button" onClick={removePhoto} className={option}>
                            <Trash2 size={18} className="text-red-500" /> Remove photo
                        </button>
                    )}
                </div>
            )}

            <input ref={cameraInput} type="file" accept="image/*" capture="user" className="hidden" onChange={onFileChange} />
            <input ref={galleryInput} type="file" accept="image/*" className="hidden" onChange={onFileChange} />

            {webcamOpen && (
                <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-black/90 p-4">
                    <button type="button" aria-label="Close camera" onClick={() => setWebcamOpen(false)} className="absolute right-4 top-4 text-white">
                        <X size={28} />
                    </button>
                    <video ref={videoRef} autoPlay playsInline muted className="max-h-[70vh] w-full max-w-md rounded-2xl bg-black -scale-x-100" />
                    <button type="button" onClick={capture} className="rounded-full bg-primary px-8 py-3 font-bold text-white">
                        Capture
                    </button>
                </div>
            )}
        </div>
    );
};

export default ProfilePhotoPicker;
