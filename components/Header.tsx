import React from 'react';
import { Mic2, Sparkles } from 'lucide-react';

const Header: React.FC = () => {
  return (
    <header className="border-b border-gray-800 bg-gray-900/50 backdrop-blur-md sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="bg-indigo-600 p-2 rounded-lg shadow-lg shadow-indigo-500/20">
            <Mic2 className="w-6 h-6 text-white" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
              TubeVox <span className="text-indigo-400">AI</span>
            </h1>
            <p className="text-xs text-gray-400">Extracteur Audio &amp; Vidéo YouTube</p>
          </div>
        </div>
        <div className="flex items-center gap-4">
          <span className="hidden md:flex items-center gap-1 text-xs font-medium px-3 py-1 rounded-full bg-gray-800 text-gray-300 border border-gray-700">
            <Sparkles className="w-3 h-3 text-yellow-400" />
            Audio, MP4 &amp; Transcription
          </span>
        </div>
      </div>
    </header>
  );
};

export default Header;