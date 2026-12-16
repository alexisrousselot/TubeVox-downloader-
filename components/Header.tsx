import React from 'react';
import { Scissors } from 'lucide-react';

const Header: React.FC = () => {
  return (
    <header className="border-b border-gray-800 bg-gray-950/90 backdrop-blur-md sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-8">
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="bg-indigo-600 p-1.5 rounded-lg">
            <Scissors className="w-4 h-4 text-white" />
          </div>
          <h1 className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            TubeVox <span className="text-indigo-400">Studio</span>
          </h1>
        </div>
        <div className="hidden md:flex items-center gap-3 text-xs text-gray-400 whitespace-nowrap shrink-0">
          <span>Clips 9:16</span>
          <span aria-hidden="true">·</span>
          <span>Sous-titres dynamiques</span>
          <span aria-hidden="true">·</span>
          <span>Audio &amp; MP4</span>
        </div>
      </div>
    </header>
  );
};

export default Header;