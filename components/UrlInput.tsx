import React, { useState } from 'react';
import { Search, Link as LinkIcon, AlertCircle } from 'lucide-react';
import { LoadingState } from '../types';

interface UrlInputProps {
  onAnalyze: (url: string) => void;
  loadingState: LoadingState;
}

const UrlInput: React.FC<UrlInputProps> = ({ onAnalyze, loadingState }) => {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!url.trim()) {
      setError('Veuillez entrer une URL YouTube valide');
      return;
    }

    if (!url.includes('youtube.com') && !url.includes('youtu.be')) {
      setError('Veuillez entrer une URL YouTube valide (youtube.com ou youtu.be)');
      return;
    }

    onAnalyze(url);
  };

  const isProcessing = loadingState === LoadingState.ANALYZING;

  return (
    <div className="w-full max-w-2xl mx-auto">
      <form onSubmit={handleSubmit} className="relative group">
        <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
          <LinkIcon className="h-5 w-5 text-gray-500 group-focus-within:text-indigo-400 transition-colors" />
        </div>
        <input
          type="text"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Collez l'URL YouTube ici..."
          className="block w-full pl-12 pr-36 py-4 bg-gray-900 border border-gray-700 rounded-2xl text-white placeholder-gray-500 focus:ring-2 focus:ring-indigo-500 focus:border-transparent outline-none transition-all shadow-xl shadow-black/20"
          disabled={isProcessing}
        />
        <button
          type="submit"
          disabled={isProcessing}
          className="absolute right-2 top-2 bottom-2 bg-indigo-600 hover:bg-indigo-500 text-white px-6 rounded-xl font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
        >
          {isProcessing ? (
            <>
              <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              <span>Analyse</span>
            </>
          ) : (
            <>
              <span>Analyser</span>
              <Search className="w-4 h-4" />
            </>
          )}
        </button>
      </form>

      {error && (
        <div className="mt-3 flex items-center gap-2 text-red-400 text-sm bg-red-950/30 p-3 rounded-lg border border-red-900/50">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      <p className="mt-4 text-center text-sm text-gray-500">
        Compatible avec les vidéos YouTube, Shorts, et liens youtu.be.
      </p>
    </div>
  );
};

export default UrlInput;